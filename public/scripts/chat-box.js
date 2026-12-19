import { boxText } from './chat-box-text.js';
import { textCount } from './text-count.js';
import { chatBoxLocalDrafts, guardedStorage } from './chat-box-local-drafts.js';
import { sameOwner } from './chat-box-draft-owner.js';
import { loadChatEditor } from './chat-text/editors.js';
import { getRequestHeaders } from './request-headers.js';
import { MacroValues as ScopeValues, takeScopeMacroValues } from './macro-values.js';
import { tabToken } from './tab-session.js';

/**
 * Chat box. Its text is the server-side draft for the message the chat ends on (the "end").
 *
 * - Saves happen only when leaving an end: in the request that moves away (`moveChatBox`), or on page hide. A save
 *   sends the text plus the changes from the base draft; the server merges them.
 * - The server pushes every draft write to all tabs (`takeChatBoxPush`); local edits newer than the push are rebased
 *   onto it.
 * - Every edit is mirrored to localStorage (chat-box-local-drafts.js) until the server confirms it, so a crash or a
 *   lost request loses nothing.
 * - A move switches `here` optimistically. The response confirms it with the new end's draft, which local edits are
 *   rebased onto (it never replaces them); a rejection restores the previous end.
 */

/**
 * @typedef {import('./chat-box-draft-owner.js').DraftOwner} DraftOwner
 * @typedef {import('./chat-box-text.js').BoxChange} BoxChange
 * @typedef {{ avatar_url: string } | { group_id: string }} ChatOf
 * @typedef {{ values: Record<string, string | null>, about?: import('./macro-values.js').MentionAbout }} DraftMacros name
 *   macro values by source
 * @typedef {{ owner: DraftOwner, text: string, macro_values?: DraftMacros }} Draft
 * @typedef {Partial<ChatOf> & { owner: DraftOwner, text: string, changes: BoxChange[], tab: string, change?: string }} LeftDraft
 *   draft to save, as sent in a request
 */

/**
 * @typedef {object} ChatBoxPage
 * @property {HTMLElement} element
 * @property {() => ChatOf | null} chat
 * @property {() => DraftOwner} endOwner
 * @property {(values: ScopeValues) => import('./chat-text/surface.js').TextSetup} setup
 * @property {() => import('./macro-values.js').MacroScope} macroScope scope for the user's macros in the open chat
 * @property {string} label
 * @property {(text: string) => Promise<{ count: number, tokenizer: unknown, key: string | null }>} countTokens must
 *   not reject
 * @property {import('./macro-pill.js').Translate} t
 */

/** Typing debounce before counting tokens, ms */
const COUNT_AFTER_MS = 400;

const localDrafts = chatBoxLocalDrafts(guardedStorage(() => globalThis.localStorage));

/** Prefix for edit ids, so ids from an earlier page load in the same tab never match this page's */
const PAGE = Math.random().toString(36).slice(2);

/**
 * @typedef {object} ChatBoxMove returned by `moveChatBox`
 * @property {LeftDraft[] | undefined} leaving drafts to send with the move request
 * @property {(draft: Draft | undefined) => void} arrive call with the response's draft; no-op once superseded by a
 *   later move or undo
 * @property {() => void} undo call on rejection; restores the previous end, keeping text typed since; no-op once
 *   superseded
 */

/**
 * @typedef {object} Here the box's current end
 * @property {ChatOf} chat
 * @property {DraftOwner | null} owner null until the move response names it
 * @property {string} base the draft as last received from the server
 * @property {Moving} [moving] set while the move to here is pending
 */

/**
 * @typedef {object} Moving
 * @property {ChatBoxMove} move
 * @property {string | undefined} since id of the latest edit before the move; later edits are rebased onto the
 *   response's draft
 * @property {string} carried text cleared by the move, restored on rejection
 * @property {Here | null} from
 */

/** @type {Here | null} */
let here = null;

/** @type {ScopeValues | undefined} */
let values;

/**
 * @param {ChatOf} chat
 * @param {Draft | null | undefined} draft
 */
function takeDraftMacros(chat, draft) {
    if (draft?.macro_values) takeScopeMacroValues(chat, draft.macro_values.values, draft.macro_values.about);
}

const tab = () => tabToken();

/** @returns {string | undefined} `${PAGE}/${editId}`, the form saves send and pushes echo */
const change = () => {
    const latest = text.latest();
    return latest === undefined ? undefined : `${PAGE}/${latest}`;
};

/**
 * @returns {{ base: string, changes: BoxChange[] }} edits not yet in `here.base`, and the text they apply to
 */
function unsaved() {
    const view = editor?.unsaved();
    if (view) return { base: view.text, changes: view.changes };
    const base = here?.base ?? '';
    const written = text.text();
    return { base, changes: written === base ? [] : [{ from: 0, to: base.length, insert: written, deleted: base }] };
}

const keepCopy = () => {
    if (!here?.owner) return;
    const written = text.text();
    const { base, changes } = unsaved();
    if (written === base) {
        localDrafts.remove(here.chat, here.owner, tab());
        return;
    }
    const latest = change();
    localDrafts.write(here.chat, here.owner, tab(), { text: written, changes, ...(latest ? { change: latest } : {}) });
};

const text = boxText('', () => queueMicrotask(keepCopy));
/** @type {import('./chat-text/chat-box-editor.js').ChatBoxEditor | null} */
let editor = null;
let displayedPlaceholder = '';

/**
 * @param {ChatOf} a
 * @param {ChatOf} b
 */
const sameChat = (a, b) => ('group_id' in a ? 'group_id' in b && a.group_id === b.group_id : 'avatar_url' in b && a.avatar_url === b.avatar_url);

/** @param {{ avatar_url?: string, group_id?: string }} given */
const chatIn = given => /** @type {ChatOf} */ (typeof given.group_id === 'string' ? { group_id: given.group_id } : { avatar_url: given.avatar_url });

/**
 * @param {ChatOf} chat
 * @param {DraftOwner} owner
 */
const isHere = (chat, owner) => here !== null && sameChat(here.chat, chat) && sameOwner(here.owner, owner);

/** @type {ChatBoxPage | null} */
let page = null;

/**
 * Sets the server draft to `base` without changing the shown text; the difference becomes unsaved edits.
 * @param {string} base
 */
function rebase(base) {
    if (!here) return;
    here.base = base;
    if (editor) editor.rebase(base);
    else text.rebased(base, undefined);
}

/**
 * Call when the open chat's end changes without a user move (a sent message, a stored reply). The box moves to the
 * new end, which has no draft yet.
 */
export function chatBoxFollowEnd() {
    follow(null);
}

/**
 * Call after a cut moves the chat's end back to an earlier message.
 * @param {Draft | undefined} draft the new end's draft, from the cut response
 */
export function chatBoxFollowCut(draft) {
    if (draft) follow(draft);
}

/**
 * @param {Draft | null} known the new end's draft if the response included it
 */
function follow(known) {
    const chat = page?.chat();
    if (!page || !here || here.moving || !chat || !sameChat(chat, here.chat)) return;
    const owner = known?.owner ?? page.endOwner();
    const was = here;
    if (sameOwner(owner, was.owner)) return;
    takeDraftMacros(was.chat, known);
    here = { chat: was.chat, owner, base: was.base };
    rebase(known?.text ?? '');
    editor?.redraw();
    keepCopy();
    localDrafts.remove(was.chat, was.owner, tab());
}

/**
 * Loads the editor library and mounts the box in `dependencies.element`.
 * @param {ChatBoxPage} dependencies
 * @returns {Promise<void>} resolves once the editor is mounted
 */
export async function initChatBox(dependencies) {
    page = dependencies;
    values = new ScopeValues(() => dependencies.macroScope());
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') keepLeft();
    });
    window.addEventListener('pagehide', () => keepLeft());
    await loadChatEditor();
    const { chatBoxEditor } = await import('./chat-text/chat-box-editor.js');
    const countHost = document.createElement('span');
    countHost.className = 'chat_box_count';
    const count = textCount(countHost, { t: dependencies.t, draft: { count: dependencies.countTokens, after: COUNT_AFTER_MS } });
    editor = chatBoxEditor({
        parent: page.element,
        text,
        setup: page.setup(values),
        macroValue: values.valueOf,
        macroValues: values,
        label: page.label,
        maxHeight: '50dvh',
        beside: countHost,
        changed: count.show,
    });
    const view = editor.view;
    text.bind(() => view.state.doc.toString());
    count.show(view.state.doc.toString());
    if (displayedPlaceholder) editor.placeholder(displayedPlaceholder);
}

/**
 * Saves the draft on page hide. Uses `keepalive` so the request can outlive the page; the local copy stays until the
 * response confirms the save.
 * @returns {Promise<void>}
 */
async function keepLeft() {
    const [leaving] = leavingChatBox() ?? [];
    if (!leaving) return;
    try {
        const response = await fetch('/api/chats/draft', { method: 'POST', keepalive: true, headers: getRequestHeaders(), body: JSON.stringify(leaving) });
        if (!response.ok) throw new Error(`POST /api/chats/draft: ${response.status}`);
        const draftSave = await response.json();
        chatBoxLeft([{ ...leaving, sent: leaving.text, left: draftSave.left, text: draftSave.text }]);
    } catch (error) {
        console.warn('chatBox: draft save failed', error);
    }
}

/**
 * @returns {string}
 */
export function chatBoxText() {
    return text.text();
}

/**
 * Clears the box and returns its text for sending. Restore it with `giveBackChatBoxText` if the send is not made.
 * @returns {TakenText}
 */
export function takeChatBoxText() {
    follow(null);
    const taken = text.text();
    const sent = here?.owner ? { ...here.owner, text: taken, changes: unsaved().changes } : null;
    const from = here?.owner ? { chat: here.chat, owner: here.owner } : null;
    if (taken !== '') writeChatBox('');
    return { text: taken, sent, from };
}

/**
 * @typedef {object} TakenText
 * @property {string} text
 * @property {(DraftOwner & { text: string, changes: BoxChange[] }) | null} sent owner and changes, so the server can
 *   remove the sent text from the draft
 * @property {{ chat: ChatOf, owner: DraftOwner } | null} from
 */

/**
 * Restores text from `takeChatBoxText` after a send is not made. If the box is still at `taken.from`, prepends it to
 * the current text; otherwise stores it as a local copy for that end, which the next chat open sends.
 * @param {TakenText} taken
 */
export function giveBackChatBoxText(taken) {
    if (taken.text === '') return;
    const { from, sent } = taken;
    if (!from || !sent || isHere(from.chat, from.owner)) {
        writeChatBox(taken.text + text.text());
        return;
    }
    localDrafts.setApart(from.chat, from.owner, tab());
    localDrafts.write(from.chat, from.owner, tab(), { text: taken.text, changes: sent.changes });
}

/**
 * Replaces the box's text as a single undoable user edit.
 * @param {string} written
 */
export function writeChatBox(written) {
    const view = editor?.view;
    if (!view) {
        text.replace(written);
        keepCopy();
        return;
    }
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: written }, selection: { anchor: written.length }, userEvent: 'input.set' });
}

/**
 * @returns {LeftDraft[] | undefined} the unsaved draft to send with a request that leaves the current end; undefined
 *   if nothing is unsaved
 */
export function leavingChatBox() {
    if (!here?.owner) return undefined;
    const written = text.text();
    const { base, changes } = unsaved();
    if (written === base) return undefined;
    const latest = change();
    return [{ ...here.chat, owner: here.owner, text: written, changes, tab: tab(), ...(latest ? { change: latest } : {}) }];
}

/**
 * Drafts to send with a chat open: `leavingChatBox()` plus every unconfirmed local copy from any tab and chat, so
 * copies from closed tabs are flushed. Sending a copy that is already merged is a no-op on the server, so copies of
 * live tabs are sent too.
 * @returns {LeftDraft[] | undefined}
 */
export function openingChatBox() {
    const own = tab();
    const live = here;
    const kept = localDrafts.all().filter(copy => !(copy.tab === own && live && sameChat(live.chat, copy.chat) && sameOwner(live.owner, copy.owner)));
    const all = [...leavingChatBox() ?? [], ...kept.map(copy => ({ ...copy.chat, owner: copy.owner, text: copy.text, changes: copy.changes, tab: copy.tab, ...(copy.change ? { change: copy.change } : {}) }))];
    return all.length ? all : undefined;
}

/**
 * Drops local copies the server reports as 'saved' or 'missing' (owner gone). Copies with no result are kept and
 * resent. The merged draft arrives later as a push.
 * @param {unknown} left the response's `left`
 */
export function chatBoxLeft(left) {
    if (!Array.isArray(left)) return;
    for (const draft of left) {
        if (!draft || typeof draft !== 'object' || typeof draft.sent !== 'string' || !draft.owner) continue;
        if (typeof draft.avatar_url !== 'string' && typeof draft.group_id !== 'string') continue;
        if (draft.left !== 'saved' && draft.left !== 'missing') continue;
        localDrafts.confirm(chatIn(draft), draft.owner, typeof draft.tab === 'string' ? draft.tab : tab(), draft.sent);
    }
}

/**
 * Applies a server draft push (from any tab or device) if the box is at that end. If `frame.change` carries this
 * page's prefix, the draft includes local edits up to that id. Ignored during a move; the move response carries the
 * draft instead.
 * @param {{ tree?: { avatar?: string, group?: string }, owner?: DraftOwner, text?: unknown, tab?: unknown, change?: unknown }} frame
 */
export function takeChatBoxPush(frame) {
    const tree = frame.tree;
    if (!tree || !frame.owner || typeof frame.text !== 'string' || !here || here.moving) return;
    const chat = /** @type {ChatOf} */ (typeof tree.group === 'string' ? { group_id: tree.group } : { avatar_url: tree.avatar });
    const greeting = here.owner !== null && 'greeting' in frame.owner && 'greeting' in here.owner;
    if (!(greeting ? sameOwner(here.owner, frame.owner) : isHere(chat, frame.owner))) return;
    const own = frame.tab === tab() && typeof frame.change === 'string' && frame.change.startsWith(`${PAGE}/`);
    here.base = frame.text;
    text.heard(frame.text, own ? /** @type {string} */ (frame.change).slice(PAGE.length + 1) : undefined);
    queueMicrotask(keepCopy);
}

/**
 * Moves the box to another end or chat before the request is sent. Send `move.leaving` with the request (on a chat
 * open it includes all local copies), then call `arrive` or `undo`.
 *
 * The box is cleared until the response brings the new draft. Text with no owner (typed before any chat opened, or
 * during a move with `owner: null`) stays and belongs to the new end. An existing local copy for the target end is
 * set apart so the box's copy doesn't overwrite it; the next chat open sends it. A move to the current end only
 * carries the text.
 * @param {object} to
 * @param {ChatOf | null} [to.chat] defaults to the open chat
 * @param {DraftOwner | null} [to.owner] null when only the response can name it (opening a chat, or a path the page
 *   hasn't loaded); defaults to the open chat's current end
 * @param {boolean} [to.opening] the request opens a chat
 * @returns {ChatBoxMove}
 */
export function moveChatBox({ chat = page?.chat() ?? null, owner, opening = false }) {
    const leaving = opening ? openingChatBox() : leavingChatBox();
    const from = here;
    const target = owner === undefined ? page?.endOwner() ?? null : owner;
    /** @type {ChatBoxMove} */
    const move = {
        leaving,
        arrive: draft => arrived(move, draft),
        undo: () => undone(move),
    };
    if (!chat) return move;
    const stays = Boolean(from?.owner && target && sameChat(from.chat, chat) && sameOwner(from.owner, target));
    const carries = Boolean(from?.owner) && !stays;
    /** @type {Moving} */
    const moving = { move, since: carries || stays ? text.latest() : from?.moving?.since, carried: carries ? text.text() : '', from };
    if (stays && from) {
        here = { ...from, moving };
        return move;
    }
    here = { chat, owner: target, base: '', moving };
    if (target) localDrafts.setApart(chat, target, tab());
    if (carries) text.replace('');
    editor?.redraw();
    return move;
}

/**
 * @param {ChatBoxMove} move
 * @param {Draft | undefined} draft
 */
function arrived(move, draft) {
    if (here?.moving?.move !== move) return;
    const { since } = here.moving;
    const owner = draft?.owner ?? here.owner ?? page?.endOwner() ?? null;
    if (!owner) return;
    if (here.owner && !sameOwner(here.owner, owner)) localDrafts.remove(here.chat, here.owner, tab());
    if (!here.owner || !sameOwner(here.owner, owner)) localDrafts.setApart(here.chat, owner, tab());
    takeDraftMacros(here.chat, draft);
    const base = draft?.text ?? here.base;
    here = { chat: here.chat, owner, base };
    if (text.text() === '') {
        writeChatBox(base);
        rebase(base);
    } else if (editor) {
        text.heard(base, since);
    } else {
        rebase(base);
    }
    editor?.redraw();
    queueMicrotask(keepCopy);
}

/**
 * @param {ChatBoxMove} move
 */
function undone(move) {
    if (here?.moving?.move !== move) return;
    const { carried, from } = here.moving;
    const restored = carried + text.text();
    if (here.owner && !(from?.owner && sameChat(from.chat, here.chat) && sameOwner(from.owner, here.owner))) localDrafts.remove(here.chat, here.owner, tab());
    here = from;
    if (here) rebase(here.base);
    if (text.text() !== restored) writeChatBox(restored);
    editor?.redraw();
    queueMicrotask(keepCopy);
}

/**
 * Completes the pending move to `chat` (`ChatBoxMove.arrive`). With no pending move, moves the box to `draft.owner`
 * now; the current text is kept as a local copy for its old end.
 * @param {ChatOf} chat
 * @param {Draft | undefined} draft
 */
export function arriveChatBox(chat, draft) {
    if (here?.moving && sameChat(here.chat, chat)) {
        here.moving.move.arrive(draft);
        return;
    }
    if (!draft) return;
    if (here && isHere(chat, draft.owner)) {
        takeDraftMacros(chat, draft);
        return;
    }
    moveChatBox({ chat, owner: draft.owner }).arrive(draft);
}

/**
 * Undoes the pending move to `chat` (`ChatBoxMove.undo`).
 * @param {ChatOf} chat
 */
export function chatBoxMoveRejected(chat) {
    if (here?.moving && sameChat(here.chat, chat)) here.moving.move.undo();
}

/**
 * Deletes local copies for a deleted chat.
 * @param {ChatOf} chat
 */
export function dropChatBoxChat(chat) {
    localDrafts.dropChat(chat);
}

/**
 * @param {string} placeholder
 */
export function setChatBoxPlaceholder(placeholder) {
    displayedPlaceholder = placeholder;
    editor?.placeholder(placeholder);
}

export function focusChatBox() {
    editor?.view.focus();
}

/** @returns {boolean} */
export function chatBoxFocused() {
    return editor?.view.hasFocus === true;
}

/** @returns {boolean} true while completions are shown; they take Enter and the arrow keys */
export function chatBoxSuggesting() {
    return editor?.suggesting() === true;
}
