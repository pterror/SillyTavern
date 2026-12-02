import { DOMPurify } from '../lib.js';
import { chat } from './chat-state.js';
import { loadChatEditor } from './chat-text/editors.js';
import { macroValuePieces } from './chat-text/macros.js';
import { chatHtmlPolicy } from './chat-text/policy.js';
import { MESSAGE_TEXT, REASONING_TEXT, renderedText, showText, stopText, textReader } from './chat-text/surface.js';
import { cachedMacroSources, MacroValues, macroScopeKey, speakerScope } from './macro-values.js';
import { withFilledAbout } from './macro-pill.js';
import { authorshipLookup, macroAuthorshipOf } from './text-authorship.js';

/**
 * @typedef {import('./chat-text/surface.js').TextSetup} TextSetup
 */

/**
 * What drawing the chat's text reads from the page
 * @typedef {object} MessageTextPage
 * @property {() => Record<string, any>} settings the settings text is drawn by (`power_user`)
 * @property {() => import('./macro-values.js').MacroScope | null} chatScope the open chat's macros are filled in from:
 *   its character or group, and where it is read up to; none with no chat open
 * @property {(macroName: string, options: { name?: string }) => import('./macro-pill.js').MacroPerson | null} macroPerson
 * @property {(text: string) => string} substituteNames for settings that hold name macros
 * @property {string} systemName the name the app's own messages are from
 * @property {(displayedIn: Element, message: () => ChatMessage | undefined) => import('@pterror/interact-editor/reader').Overlay} loreMarks
 * @property {(displayedIn: Element, message: () => ChatMessage | undefined) => import('@pterror/interact-editor/reader').Overlay} chatLinks
 * @property {() => boolean} mediaAllowed whether media from other sites is loaded
 * @property {() => void} mediaBlocked hears that media from another site was hidden
 * @property {() => boolean} autoplay whether media plays as it is shown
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
 * @returns {import('@pterror/interact-markdown/look').Html}
 */
const policyFor = styleScope => chatHtmlPolicy({
    mediaAllowed: () => page.mediaAllowed(),
    autoplay: () => page.autoplay(),
    styleScope,
    blocked: () => page.mediaBlocked(),
});

/**
 * Where the style elements of a text apply
 * @typedef {object} StyleScope
 * @property {string} selector the selector their rules are limited to, '' for none
 * @property {import('@pterror/interact-markdown/look').Html} html the HTML policy, with style elements so limited
 * @property {string} [className] the class of the element the text is drawn in, for a scope of that element alone
 */

/**
 * @param {string} selector
 * @param {string} [className]
 * @returns {StyleScope}
 */
const styleScope = (selector, className) => ({ selector, html: policyFor(selector), ...(className ? { className } : {}) });

/** @type {StyleScope} the open chat's: every message's styles apply in the text of each of its messages */
const CHAT_STYLES = styleScope('#chat .mes_text ');

let ownScopes = 0;

/**
 * @returns {StyleScope} a scope for a text shown by itself, outside the chat: its styles apply only in the element it
 *   is drawn in
 */
export function ownStyleScope() {
    const className = `text-scope-${++ownScopes}`;
    return styleScope(`.${className} `, className);
}

/**
 * @param {string} selector
 * @returns {StyleScope} a scope of the elements the selector picks, '' for anywhere
 */
export const styleScopeOf = selector => styleScope(selector);

/** @type {StyleScope} the chat box's: its text is drawn only in its editor */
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
 * @param {string | null} speaker null for the person
 * @param {string | null} [persona] the persona the texts were written with; null for the chat's now
 * @returns {MacroValues} the values of the macros of the open chat's texts from the speaker
 */
export function chatMacroValues(speaker, persona = null) {
    return new MacroValues(() => speakerScope(page.chatScope() ?? {}, speaker, persona));
}

/**
 * @param {ChatMessage} message
 * @returns {MacroValues} the values of the macros of a message of the open chat: its speaker's, with the persona it
 *   was written with
 */
const messageMacroValues = message => chatMacroValues(speakerOf(message), typeof message.persona === 'string' ? message.persona : null);

/**
 * @param {MacroValues} values
 * @returns {import('./chat-text/macros.js').MacroValueSource} the values as a text being drawn reads them: one not known
 *   is asked for
 */
const macroValueReader = values => ({ get: source => values.read(source), about: name => values.about(name), people: name => values.people(name) });

/**
 * @param {MacroValues} values
 * @returns {string} what tells drawings with these values from drawings with others
 */
const valuesKey = values => `${macroScopeKey(values.scope())}#${values.version()}`;

/** @type {Readonly<Record<string, string>>} the styles of each kind of a chat's text; a bias has its own */
const STYLES_OF_KIND = { message: MESSAGE_TEXT, swipe: MESSAGE_TEXT, 'chat-box': MESSAGE_TEXT, reasoning: REASONING_TEXT };

/**
 * @param {StyleScope} scope
 * @returns {Pick<TextSetup, 'html' | 'scopeClass'>}
 */
const scopedHtml = scope => ({ html: scope.html, ...(scope.className ? { scopeClass: scope.className } : {}) });

/**
 * @param {string | null} speaker
 * @param {string} kind
 * @param {MacroValues} values the values of the text's macros
 * @param {Element | null} [loreIn] the message's text element, for its lore marks and the names it writes; none for
 *   text without them
 * @param {import('./text-authorship.js').MacroAuthorship | null} [authorship] who wrote the text, as its macros are drawn;
 *   none for a text whose macros are all drawn from its scope
 * @param {StyleScope} [scope] where its styles apply; by default the open chat's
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

/** @type {import('./text-authorship.js').MacroAuthorship} a reasoning's: the model's, its macros drawn as written */
const MODEL_TEXT = Object.freeze({ generated: [], allLiteral: /** @type {true} */ (true) });

/** @type {WeakMap<Element, ChatMessage>} */
const displayedMessages = new WeakMap();

/**
 * @param {ChatMessage} message a message a model's reply is streaming into, with the streaming's times
 * @param {number} from where the reply starts in its text
 * @returns {import('./text-authorship.js').MacroAuthorship} who wrote its text: what it held before the reply as stored,
 *   the reply the model's, as the open-ended range `[from, Infinity)`, the same for every piece the stream adds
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
 * @param {Element} element a message's text element
 * @returns {ChatMessage | undefined} the message as the chat has it now, or as it was shown when it isn't in the chat
 */
function messageDisplayedIn(element) {
    const id = element.closest('.mes')?.getAttribute('mesid');
    return (id === null || id === undefined ? undefined : chat[Number(id)]) ?? displayedMessages.get(element);
}

/**
 * @param {ChatMessage} message
 * @returns {boolean} whether the message is the app's own, its text the page's HTML rather than chat text
 */
const isAppMessage = message => Boolean(message.is_system) && message.name === page.systemName;

/**
 * Shows a message's text in its text element. The app's own messages are its HTML; every other is drawn by the
 * reader from the text as stored.
 * @param {Element} element the message's `.mes_text`
 * @param {ChatMessage} message
 * @param {{ fade?: boolean, streamedFrom?: number }} [options] fade: the text is a reply being streamed, and what it
 *   adds fades in; streamedFrom: where the text a model is streaming into it starts, which is the model's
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

/** @type {WeakMap<Element, { redraw: () => void }>} the editor open on a message's text or reasoning element */
const openEditors = new WeakMap();

/**
 * Says an editor is open on a message's text or reasoning element, so drawing it again draws the editor's macros
 * again too
 * @param {Element} element
 * @param {{ redraw: () => void } | null} editor none when it closed
 */
export function editingIn(element, editor) {
    if (editor) openEditors.set(element, editor);
    else openEditors.delete(element);
}

/**
 * Draws a message's text again, from scratch; in an editor open in it, its macros
 * @param {Element} element the message's `.mes_text`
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
 * Shows a message's reasoning in its reasoning element, and draws the macros of a reasoning editor open on it again
 * @param {Element} element the message's `.mes_reasoning`
 * @param {ChatMessage} message
 * @param {string} reasoning
 * @param {{ fade?: boolean }} [options] fade: the reasoning is being streamed
 */
export function showReasoningText(element, message, reasoning, { fade = false } = {}) {
    openEditors.get(element)?.redraw();
    showText(element, reasoning, chatSetup(speakerOf(message), 'reasoning', messageMacroValues(message), null, MODEL_TEXT), { fade });
}

/**
 * An alternative's text in an editor, as the list reads it
 * @param {object} options
 * @param {HTMLElement} options.host The Solid-owned mount point.
 * @param {string} options.name the speaker
 * @param {boolean} options.isUser
 * @param {MacroValues} options.values the values of its macros
 * @param {import('./text-authorship.js').MacroAuthorship | null} [options.authorship] who wrote it, as its macros are drawn
 * @param {string} options.text
 * @param {() => void} options.changed hears each edit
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
 * Shows the bias of a message's reply in its bias line
 * @param {Element} element the message's `.mes_bias`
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
 * A text drawn as a message of the open chat from the given speaker, once, for a place outside the chat
 * @param {string} text
 * @param {{ name: string, isUser: boolean }} speaker
 * @returns {HTMLElement}
 */
function renderedMessageText(text, { name, isUser }) {
    return renderedText(text, chatSetup(isUser ? null : name, 'message', chatMacroValues(isUser ? null : name)));
}

/**
 * An alternative of a message drawn for the list of alternatives, the parts a search matched marked
 * @param {{ host: HTMLElement, name: string, isUser: boolean, values: MacroValues, authorship?: import('./text-authorship.js').MacroAuthorship | null }} swipe
 *   values: the values of its macros; authorship: who wrote it, as its macros are drawn
 * @returns {{ show: (text: string, matches: readonly number[] | null) => void, stop: () => void }}
 */
export function swipeReader({ host, name, isUser, values, authorship = null }) {
    const scope = ownStyleScope();
    /** @type {readonly number[] | null} */
    let matches = null;
    /** @type {Set<() => void>} */
    const listeners = new Set();
    /** @type {import('@pterror/interact-editor/reader').Overlay} */
    const search = {
        ranges() {
            /** @type {import('@pterror/interact-editor/reader').Range[]} */
            const ranges = [];
            for (let i = 0; matches && i + 1 < matches.length; i += 2) ranges.push({ from: matches[i], to: matches[i + 1], class: 'match' });
            return ranges;
        },
        watch(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
    /** @returns {TextSetup} */
    const setupNow = () => ({ ...chatSetup(isUser ? null : name, 'swipe', values, null, authorship, scope), overlays: () => [search], now: setupNow });
    const messageReader = textReader(setupNow(), host);
    return {
        show(text, found) {
            const changed = JSON.stringify(found) !== JSON.stringify(matches);
            matches = found ? [...found] : null;
            messageReader.show(text);
            if (changed) for (const listener of listeners) listener();
        },
        stop: messageReader.stop,
    };
}

/**
 * How a card's text is drawn where it is previewed: a greeting as a message, the creator's notes and the description
 * with HTML, the rest with HTML shown as text and markdown's links and images drawn
 * @param {'greeting' | 'notes' | 'literal'} kind
 * @param {{ values: MacroValues, person: (macroName: string) => import('./macro-pill.js').MacroPerson | null, scope: StyleScope }} options
 *   scope: where its styles apply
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
 * The macros the page holds values of, for an action that may change their values to be answered with them
 * (`replaceMacroValues`), with where the open chat is read up to
 * @returns {{ avatar_url?: string, group_id?: string, at?: string | null, scopes: ReturnType<typeof cachedMacroSources> } | undefined}
 */
export function displayedMessageMacros() {
    const scopes = cachedMacroSources();
    return scopes.length ? { ...(page.chatScope() ?? {}), scopes } : undefined;
}

/**
 * The style elements a message's text draws
 * @param {ChatMessage} message
 * @returns {HTMLStyleElement[]}
 */
export function messageStyles(message) {
    if (!message || isAppMessage(message)) return [];
    const text = String(message.mes ?? '');
    // A style element is drawn only from one written in the text; macros are drawn as their values, never as HTML
    if (!/<style/i.test(text)) return [];
    return [...renderedMessageText(text, { name: String(message.name ?? ''), isUser: Boolean(message.is_user) }).querySelectorAll('style')];
}

/**
 * How the chat box draws what is written in it: as the person's message will be drawn
 * @param {MacroValues} values the values of its macros
 * @returns {TextSetup}
 */
export function chatBoxSetup(values) {
    return chatSetup(null, 'chat-box', values, null, null, CHAT_BOX_STYLES);
}

/**
 * How a message's text, or its reasoning, is drawn in an editor opened in it: as the message draws it, with the values
 * the message is drawn with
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
