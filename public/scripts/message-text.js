import { DOMPurify } from '../lib.js';
import { chat } from './chat-state.js';
import { loadChatEditor } from './chat-text/editors.js';
import { macroValuePieces } from './chat-text/macros.js';
import { chatHtmlPolicy } from './chat-text/policy.js';
import { MESSAGE_TEXT, REASONING_TEXT, renderedText, showText, stopText, textReader } from './chat-text/surface.js';
import { cachedMacroSources, MacroValues, macroScopeKey, speakerScope, takeScopeMacroValues } from './macro-values.js';
import { withFilledAbout } from './macro-pill.js';
import { authorshipLookup, macroAuthorshipFrom, macroAuthorshipOf } from './text-authorship.js';

/**
 * @typedef {import('./chat-text/surface.js').TextSetup} TextSetup
 */

/**
 * Page dependencies injected by `initMessageText`.
 * @typedef {object} MessageTextPage
 * @property {() => Record<string, any>} settings `power_user`.
 * @property {() => import('./macro-values.js').MacroScope | null} chatScope Open chat's character or group and `at`;
 *   null with no chat open.
 * @property {(macroName: string, options: { name?: string }) => import('./macro-pill.js').MacroPerson | null} macroPerson
 * @property {(text: string) => string} substituteNames Expands name macros in settings strings.
 * @property {string} systemName Sender name of app-generated system messages.
 * @property {(displayedIn: Element, message: () => ChatMessage | undefined) => import('@pterror/interact-text/viewer').Overlay} loreMarks
 * @property {(displayedIn: Element, message: () => ChatMessage | undefined) => import('@pterror/interact-text/viewer').Overlay} chatLinks
 * @property {() => boolean} mediaAllowed True if external media may load.
 * @property {() => void} mediaBlocked Called when external media was hidden.
 * @property {() => boolean} autoplay
 * @property {import('./macro-pill.js').Translate} t
 */

/** @type {MessageTextPage} */
let page;

/**
 * @param {MessageTextPage} dependencies
 */
export function initMessageText(dependencies) {
    page = dependencies;
}

/**
 * @param {ChatMessage} message
 * @returns {string | null}
 */
const speakerOf = message => (message.is_user ? null : String(message.name ?? ''));

/**
 * @param {string} styleScope
 * @returns {import('@pterror/interact-markdown/rules').Html}
 */
const policyFor = styleScope => chatHtmlPolicy({
    mediaAllowed: () => page.mediaAllowed(),
    autoplay: () => page.autoplay(),
    styleScope,
    blocked: () => page.mediaBlocked(),
});

/**
 * Scoping for `<style>` elements in a text.
 * @typedef {object} StyleScope
 * @property {string} selector Prefix applied to their rules; '' for unscoped.
 * @property {import('@pterror/interact-markdown/rules').Html} html HTML policy that applies `selector`.
 * @property {string} [className] Class to put on the host element when the scope is that element alone.
 */

/**
 * @param {string} selector
 * @param {string} [className]
 * @returns {StyleScope}
 */
const styleScope = (selector, className) => ({ selector, html: policyFor(selector), ...(className ? { className } : {}) });

/** @type {StyleScope} Shared by all messages: a message's styles apply to every message text in #chat. */
const CHAT_STYLES = styleScope('#chat .mes_text ');

let ownScopes = 0;

/**
 * @returns {StyleScope} New unique scope confined to one host element, for text shown outside the chat.
 */
export function ownStyleScope() {
    const className = `text-scope-${++ownScopes}`;
    return styleScope(`.${className} `, className);
}

/**
 * @param {string} selector
 * @returns {StyleScope} Scope limited to `selector`; '' for unscoped.
 */
export const styleScopeOf = selector => styleScope(selector);

/** @type {StyleScope} */
const CHAT_BOX_STYLES = ownStyleScope();

/**
 * @param {boolean} dialogueQuotes
 * @returns {TextSetup['grammar']}
 */
function grammarOptions(dialogueQuotes) {
    const settings = page.settings();
    const escapes = String(settings.markdown_escape_strings ?? '');
    return {
        dialogueQuotes,
        encodeTags: Boolean(settings.encode_tags),
        escapeLines: escapes ? page.substituteNames(escapes).split(',').filter(Boolean) : [],
        reasoningMarkers: [settings.reasoning?.prefix ?? '', settings.reasoning?.suffix ?? ''],
    };
}

/**
 * @param {string | null} speaker Null for the user.
 * @param {string | null} [persona] Persona the texts were written with; null for the current one.
 * @returns {MacroValues} Macro values for `speaker` in the open chat.
 */
export function chatMacroValues(speaker, persona = null) {
    return new MacroValues(() => speakerScope(page.chatScope() ?? {}, speaker, persona));
}

/**
 * @param {ChatMessage} message
 * @returns {MacroValues} For the message's speaker and `message.persona`.
 */
const messageMacroValues = message => chatMacroValues(speakerOf(message), typeof message.persona === 'string' ? message.persona : null);

/**
 * @param {MacroValues} values
 * @returns {import('./chat-text/macros.js').MacroValueSource} Reader that fetches unknown values (`MacroValues.read`).
 */
const macroValueReader = values => ({ get: source => values.read(source), about: name => values.about(name), people: name => values.people(name) });

/**
 * @param {MacroValues} values
 * @returns {string} Scope key plus version; changes whenever the values do.
 */
const valuesKey = values => `${macroScopeKey(values.scope())}#${values.version()}`;

/** @type {Readonly<Record<string, string>>} Text class by kind; `bias` is intentionally absent. */
const STYLES_OF_KIND = { message: MESSAGE_TEXT, swipe: MESSAGE_TEXT, 'chat-box': MESSAGE_TEXT, reasoning: REASONING_TEXT };

/**
 * @param {StyleScope} scope
 * @returns {Pick<TextSetup, 'html' | 'scopeClass'>}
 */
const scopedHtml = scope => ({ html: scope.html, ...(scope.className ? { scopeClass: scope.className } : {}) });

/**
 * @param {string | null} speaker
 * @param {string} kind
 * @param {MacroValues} values
 * @param {Element | null} [loreIn] Message text element, enabling lore marks and chat links; null to disable.
 * @param {import('./text-authorship.js').MacroAuthorship | null} [authorship] Which ranges are model-generated (macros
 *   shown literally); null when all macros resolve from the scope.
 * @param {StyleScope} [scope] Defaults to CHAT_STYLES.
 * @returns {TextSetup}
 */
function chatSetup(speaker, kind, values, loreIn = null, authorship = null, scope = CHAT_STYLES) {
    const grammar = grammarOptions(true);
    const valueReader = macroValueReader(values);
    return {
        key: JSON.stringify([kind, grammar, authorship, scope.selector]),
        macrosKey: JSON.stringify([speaker, valuesKey(values)]),
        grammar,
        ...scopedHtml(scope),
        macro: macroValuePieces(valueReader, name => withFilledAbout(page.macroPerson(name, { name: speaker ?? '' }), name, valueReader.about), page.t, authorshipLookup(authorship)),
        macroValue: valueReader.get,
        authorship,
        ...(kind in STYLES_OF_KIND ? { styles: STYLES_OF_KIND[kind] } : {}),
        ...(loreIn ? { overlays: () => [page.loreMarks(loreIn, () => messageDisplayedIn(loreIn)), page.chatLinks(loreIn, () => messageDisplayedIn(loreIn))] } : {}),
        now: () => chatSetup(speaker, kind, values, loreIn, authorship, scope),
    };
}

/** @type {import('./text-authorship.js').MacroAuthorship} All model-generated, so macros are shown literally. Used for reasoning. */
const MODEL_TEXT = Object.freeze({ generated: [], allLiteral: /** @type {true} */ (true) });

/** @type {WeakMap<Element, ChatMessage>} */
const displayedMessages = new WeakMap();

/**
 * @param {ChatMessage} message Message being streamed into.
 * @param {number} from Offset in `mes` where the streamed reply starts.
 * @returns {import('./text-authorship.js').MacroAuthorship} Stored authorship of `mes` before `from`, plus
 *   `[from, Infinity)` as generated, so the result stays the same as chunks arrive.
 */
function streamedMacros(message, from) {
    const text = String(message.mes ?? '');
    const before = { ...message, mes: text.slice(0, from) };
    delete before.gen_started;
    delete before.gen_finished;
    const kept = macroAuthorshipOf(before);
    /** @type {[number, number][]} */
    const generated = [...(kept?.generated ?? []), [from, Infinity]];
    return { generated };
}

/**
 * @param {Element} element Message text element.
 * @returns {ChatMessage | undefined} Current `chat` entry by `mesid`, else the message last shown in `element`.
 */
function messageDisplayedIn(element) {
    const id = element.closest('.mes')?.getAttribute('mesid');
    return (id === null || id === undefined ? undefined : chat[Number(id)]) ?? displayedMessages.get(element);
}

/**
 * @param {ChatMessage} message
 * @returns {boolean} True for app system messages, whose `mes` is HTML rather than chat text.
 */
const isAppMessage = message => Boolean(message.is_system) && message.name === page.systemName;

/**
 * Renders `message.mes` into `element`. App system messages are inserted as sanitized HTML; others go through the
 * text reader.
 * @param {Element} element The message's `.mes_text`.
 * @param {ChatMessage} message
 * @param {{ fade?: boolean, streamedFrom?: number }} [options] `fade`: fade in appended text while streaming.
 *   `streamedFrom`: offset where model-streamed text starts; see `streamedMacros`.
 */
export function showMessageText(element, message, { fade = false, streamedFrom } = {}) {
    const text = String(message.mes ?? '');
    if (isAppMessage(message)) {
        stopText(element);
        const html = document.createElement('div');
        html.className = MESSAGE_TEXT;
        html.innerHTML = DOMPurify.sanitize(text);
        element.replaceChildren(html);
        return;
    }
    displayedMessages.set(element, message);
    showText(element, text, chatSetup(speakerOf(message), 'message', messageMacroValues(message), element, streamedFrom === undefined ? macroAuthorshipOf(message) : streamedMacros(message, streamedFrom)), { fade });
}

/** @type {WeakMap<Element, { redraw: () => void }>} Open editor by `.mes_text` or `.mes_reasoning` element. */
const openEditors = new WeakMap();

/**
 * Registers an editor open in `element`, so redraws go to the editor instead.
 * @param {Element} element
 * @param {{ redraw: () => void } | null} editor Null when it closes.
 */
export function editingIn(element, editor) {
    if (editor) openEditors.set(element, editor);
    else openEditors.delete(element);
}

/**
 * Re-renders the message text from scratch, or redraws the open editor's macros if one is open.
 * @param {Element} element The message's `.mes_text`.
 * @param {ChatMessage} message
 */
export function redrawMessageText(element, message) {
    const editing = openEditors.get(element);
    if (editing) {
        editing.redraw();
        return;
    }
    stopText(element);
    showMessageText(element, message);
}

/**
 * Renders reasoning into `element` and redraws an editor open on it.
 * @param {Element} element The message's `.mes_reasoning`.
 * @param {ChatMessage} message
 * @param {string} reasoning
 * @param {{ fade?: boolean }} [options] `fade`: set while streaming.
 */
export function showReasoningText(element, message, reasoning, { fade = false } = {}) {
    openEditors.get(element)?.redraw();
    showText(element, reasoning, chatSetup(speakerOf(message), 'reasoning', messageMacroValues(message), null, MODEL_TEXT), { fade });
}

/**
 * Editor for one swipe in the swipe list.
 * @param {object} options
 * @param {HTMLElement} options.host The Solid-owned mount point.
 * @param {string} options.name Speaker name.
 * @param {boolean} options.isUser
 * @param {MacroValues} options.values
 * @param {import('./text-authorship.js').MacroAuthorship | null} [options.authorship]
 * @param {string} options.text
 * @param {() => void} options.changed Called on each edit.
 * @returns {{ text: () => string, focus: (at?: number) => void, stop: () => void }}
 */
export function swipeEditor({ host: element, name, isUser, values, authorship = null, text, changed }) {
    const scope = ownStyleScope();
    let current = text;
    let stopped = false;
    /** @type {import('./chat-text/editor.js').ChatEditor | null} */
    let editor = null;
    /** @type {number | undefined} */
    let at;
    let focusRequested = false;
    const placed = () => {
        if (!editor || !focusRequested) return;
        editor.place(Math.min(at ?? text.length, text.length));
        editor.view.focus();
    };
    void loadChatEditor().then(({ chatEditor }) => {
        if (stopped) return;
        editor = chatEditor({
            parent: element,
            setup: chatSetup(isUser ? null : name, 'swipe', values, null, authorship, scope),
            macroValue: values.valueOf,
            macroValues: values,
            speaker: isUser ? '' : name,
            initial: text,
            edited: (now) => {
                current = now;
                changed();
            },
            save: async () => {},
            className: 'swipe-editor-text mes_text',
            label: page.t`Swipe`,
        });
        placed();
    });
    return {
        text: () => current,
        focus(position) {
            at = position;
            focusRequested = true;
            placed();
        },
        stop() {
            stopped = true;
            editor?.stop();
        },
    };
}

/**
 * @param {Element} element The message's `.mes_bias`.
 * @param {ChatMessage} message
 * @param {string} bias
 */
export function showBiasText(element, message, bias) {
    if (!bias) {
        stopText(element);
        element.replaceChildren();
        return;
    }
    showText(element, bias, chatSetup(speakerOf(message), 'bias', messageMacroValues(message)));
}

/**
 * One-shot render of `text` as a message from `speaker` in the open chat, detached from the chat DOM.
 * @param {string} text
 * @param {{ name: string, isUser: boolean }} speaker
 * @returns {HTMLElement}
 */
function renderedMessageText(text, { name, isUser }) {
    return renderedText(text, chatSetup(isUser ? null : name, 'message', chatMacroValues(isUser ? null : name)));
}

/**
 * Macro values for a listed swipe: scoped to its speaker and persona, in `card` or else the open chat, seeded with the
 * values the item was sent with.
 * @param {import('@st/swipes/protocol').SwipeVoice} voice
 * @returns {MacroValues}
 */
function swipeValues({ name, role, macros, authorship, card }) {
    const speaker = role === 'user' ? null : name;
    const persona = authorship?.persona ?? null;
    const values = card === null ? chatMacroValues(speaker, persona) : new MacroValues(() => speakerScope({ avatar_url: card }, speaker, persona));
    takeScopeMacroValues(values.scope(), macros?.values, /** @type {import('./macro-values.js').MentionAbout | undefined} */ (macros?.about));
    return values;
}

/**
 * Read-only view of user text, drawn as chat draws a message: the new UI's `UserText`. A swipe's voice
 * (`SwipeVoice` in @st/swipes/protocol) reads as that swipe's speaker, with its macro values and authorship; without a
 * voice, as a message with no speaker. `show`'s marks are drawn as search matches.
 * @param {HTMLElement} host
 * @param {import('@st/protocol/voice').Voice | undefined} voice
 * @returns {import('@st/kit/host').UserTextReader}
 */
export function userTextReader(host, voice) {
    const swipe = /** @type {import('@st/swipes/protocol').SwipeVoice | undefined} */ (/** @type {unknown} */ (voice));
    /** @type {readonly import('@st/kit/host').TextMark[]} */
    let marks = [];
    /** @type {Set<() => void>} */
    const listeners = new Set();
    /** @type {import('@pterror/interact-text/viewer').Overlay} */
    const search = {
        ranges: () => marks.map(({ from, to }) => ({ from, to, class: 'match' })),
        watch(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
    const scope = ownStyleScope();
    const values = swipe === undefined ? chatMacroValues(null) : swipeValues(swipe);
    const authorship = swipe === undefined ? null : macroAuthorshipFrom(swipe.authorship);
    const speaker = swipe === undefined || swipe.role === 'user' ? null : swipe.name;
    /** @returns {TextSetup} */
    const setupNow = () => ({
        ...(swipe === undefined ? chatSetup(null, 'message', values) : chatSetup(speaker, 'swipe', values, null, authorship, scope)),
        overlays: () => [search],
        now: setupNow,
    });
    const reader = textReader(setupNow(), host);
    return {
        show(text, shown) {
            const changed = JSON.stringify(shown) !== JSON.stringify(marks);
            marks = [...shown];
            reader.setText(text);
            if (changed) for (const listener of listeners) listener();
        },
        stop: reader.stop,
    };
}

/**
 * Editor of a shared document, drawn as chat edits a message: the new UI's `UserTextEditor`. A card's voice
 * (`CardVoice` in @st/character-editor/protocol: `{ card, kind }`) substitutes macros for that character and reads as
 * its kind; without a voice, as notes with no character.
 * @param {HTMLElement} host
 * @param {import('@st/kit/host').UserTextEditing} editing
 * @returns {import('@st/kit/host').UserTextEditorDrawn}
 */
export function userTextEditor(host, { document, voice, label, placeholder, find }) {
    const { card = null, kind = 'notes' } = /** @type {{ card?: string, kind?: 'notes' | 'literal' | 'greeting' }} */ (voice ?? {});
    const values = card === null ? chatMacroValues(null) : new MacroValues(() => ({ avatar_url: card }));
    const scope = ownStyleScope();
    /** @type {import('./chat-text/editor.js').ChatEditor | null} */
    let made = null;
    let stopped = false;
    void (async () => {
        const initial = document.read().text;
        const valuesLearned = values.requestMacrosIn(initial);
        const { chatEditor, editorPage } = await loadChatEditor();
        if (stopped) return;
        const page = editorPage();
        /** @param {string} name */
        const person = name => page.person(name, '');
        made = chatEditor({
            parent: host,
            setup: cardTextSetup(kind, { values, person, scope }),
            macroValue: values.valueOf,
            macroValues: values,
            speaker: '',
            person: name => withFilledAbout(person(name), name, values.aboutOf),
            initial,
            text: { get: document.read, watch: document.watch },
            edit: () => document.edited(),
            find,
            tools: [
                { id: 'undo', label: page.t`Undo`, run: () => (document.undo(), true) },
                { id: 'redo', label: page.t`Redo`, run: () => (document.redo(), true) },
            ],
            className: 'field_editor macro_preview_content mes_text',
            label,
            placeholder,
        });
        if (await valuesLearned && !stopped) made.redraw();
    })().catch((error) => {
        console.error('[user text editor] failed to load the editor:', error);
        toastr.error(String(error?.message ?? error));
    });
    return {
        unincluded: () => made?.unincluded() ?? { text: '', changes: [] },
        shown: () => made?.view.state.doc.toString() ?? '',
        latest: () => made?.latest(),
        stop() {
            stopped = true;
            made?.stop();
        },
    };
}

/**
 * Text setup for card field previews. `greeting`: rendered like a message. `notes`: HTML allowed (creator's notes,
 * description). `literal`: HTML tags escaped; markdown links and images still render.
 * @param {'greeting' | 'notes' | 'literal'} kind
 * @param {{ values: MacroValues, person: (macroName: string) => import('./macro-pill.js').MacroPerson | null, scope: StyleScope }} options
 * @returns {TextSetup}
 */
export function cardTextSetup(kind, { values, person, scope }) {
    const valueReader = macroValueReader(values);
    const macro = macroValuePieces(valueReader, name => withFilledAbout(person(name), name, valueReader.about), page.t);
    const now = () => cardTextSetup(kind, { values, person, scope });
    const drawn = { macro, macroValue: valueReader.get, styles: MESSAGE_TEXT, now, ...scopedHtml(scope) };
    if (kind === 'greeting') {
        const grammar = grammarOptions(true);
        return { key: JSON.stringify([kind, grammar, scope.selector]), macrosKey: valuesKey(values), grammar, ...drawn };
    }
    if (kind === 'notes') {
        return { key: JSON.stringify([kind, scope.selector]), macrosKey: valuesKey(values), grammar: {}, ...drawn };
    }
    return { key: JSON.stringify([kind, scope.selector]), macrosKey: valuesKey(values), grammar: { encodeTags: true }, ...drawn };
}

/**
 * `cachedMacroSources` plus the open chat scope, for requests whose response feeds `replaceMacroValues`.
 * @returns {{ avatar_url?: string, group_id?: string, at?: string | null, scopes: ReturnType<typeof cachedMacroSources> } | undefined}
 */
export function displayedMessageMacros() {
    const scopes = cachedMacroSources();
    return scopes.length ? { ...(page.chatScope() ?? {}), scopes } : undefined;
}

/**
 * @param {ChatMessage} message
 * @returns {HTMLStyleElement[]}
 */
export function messageStyles(message) {
    if (!message || isAppMessage(message)) return [];
    const text = String(message.mes ?? '');
    // Macros expand to text, never HTML, so a <style> can only come from the literal text.
    if (!/<style/i.test(text)) return [];
    return [...renderedMessageText(text, { name: String(message.name ?? ''), isUser: Boolean(message.is_user) }).querySelectorAll('style')];
}

/**
 * Renders chat box input the way the user's sent message will render.
 * @param {MacroValues} values
 * @returns {TextSetup}
 */
export function chatBoxSetup(values) {
    return chatSetup(null, 'chat-box', values, null, null, CHAT_BOX_STYLES);
}

/**
 * Editor setup for a message's text or reasoning, matching how the message itself renders.
 * @param {ChatMessage} message
 * @param {'message' | 'reasoning'} kind
 * @returns {{ setup: TextSetup, macroValue: (source: string) => string | null | undefined, macroValues: MacroValues, speaker: string }}
 */
export function messageEditorSetup(message, kind) {
    const speaker = speakerOf(message);
    const values = messageMacroValues(message);
    const authorship = kind === 'message' ? macroAuthorshipOf(message) : MODEL_TEXT;
    return { setup: chatSetup(speaker, kind, values, null, authorship), macroValue: values.valueOf, macroValues: values, speaker: speaker ?? '' };
}
