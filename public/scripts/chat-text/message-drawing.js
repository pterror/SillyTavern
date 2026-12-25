import { authorshipLookup } from '../text-authorship.js';
import { loadChatEditor, loadedChatEditor } from './editors.js';
import { macroValuePieces } from './macros.js';
import { OUTSIDE, chatHtmlPolicy } from './policy.js';
import { MESSAGE_TEXT, REASONING_TEXT, editPosition, textReader } from './surface.js';

/**
 * Draws and edits messages of any chat: whose text it is comes with it, as a `MessageVoice` (@st/chats/protocol).
 * @typedef {import('@st/chats/protocol').MessageVoice} MessageVoice
 * @typedef {import('./surface.js').TextSetup} TextSetup
 */

/**
 * @typedef {object} MessageDrawingOptions
 * @property {() => { markdown_escape_strings?: unknown, encode_tags?: unknown, reasoning?: { prefix?: string, suffix?: string } }} settings
 * @property {(text: string) => string} substituteNames expands name macros in settings strings
 * @property {(present: readonly string[]) => boolean} mediaAllowed whether external media may load with these avatars present
 * @property {() => boolean} autoplay
 * @property {(error: unknown) => void} failed called when the editor couldn't be loaded
 * @property {import('../macro-pill.js').Translate} t
 */

/**
 * @param {import('@st/protocol/voice').Voice | undefined} voice
 * @returns {MessageVoice | null} null for another feature's voice
 */
export function messageVoiceOf(voice) {
    const given = /** @type {Partial<MessageVoice> | undefined} */ (/** @type {unknown} */ (voice));
    return given?.chat === undefined ? null : /** @type {MessageVoice} */ (given);
}

/** @param {MessageDrawingOptions} options */
export function messageDrawing({ settings, substituteNames, mediaAllowed, autoplay, failed, t }) {
    /** @returns {TextSetup['grammar']} */
    const grammarNow = () => {
        const { markdown_escape_strings: escapes, encode_tags: encodeTags, reasoning } = settings();
        return {
            dialogueQuotes: true,
            encodeTags: Boolean(encodeTags),
            escapeLines: escapes ? substituteNames(String(escapes)).split(',').filter(Boolean) : [],
            reasoningMarkers: [reasoning?.prefix ?? '', reasoning?.suffix ?? ''],
        };
    };

    /** @type {Set<string>} addresses on other sites that the user asked for */
    const askedFor = new Set();
    const asks = (/** @type {string[]} */ addresses) => {
        const [site] = addresses.map(address => URL.parse(address, globalThis.location?.href)?.host).filter(Boolean);
        return { [OUTSIDE]: JSON.stringify(addresses), 'aria-label': t`Show what is at ${site ?? addresses[0]}`, title: addresses.join('\n') };
    };

    /**
     * `<style>` in a message styles every message of its chat drawn, and nothing else.
     * @param {MessageVoice} voice
     * @param {boolean} canAsk
     */
    const scopeOf = ({ chat, present, outside }, canAsk) => {
        const scopeClass = `chat-styles-${chat.replace(/[^\w-]/g, '')}`;
        return {
            scopeClass,
            html: chatHtmlPolicy({
                mediaAllowed: address => outside === true || mediaAllowed(present) || (address !== undefined && askedFor.has(address)),
                autoplay,
                styleScope: `.${scopeClass} `,
                ...(canAsk ? { asks } : {}),
            }),
        };
    };

    /**
     * @param {MessageVoice} voice
     * @returns {import('../text-authorship.js').MacroAuthorship | null}
     */
    const authorshipOf = ({ part, generated }) => {
        if (part === 'reasoning') return { generated: [], allLiteral: true };
        const spans = generated.map(([from, to]) => /** @type {[number, number]} */ ([from, to ?? Infinity]));
        return spans.length ? { generated: spans } : null;
    };

    /**
     * @param {MessageVoice} voice
     * @param {() => import('@pterror/interact-text/viewer').Overlay[]} [overlays] left out for an editor
     * @returns {TextSetup}
     */
    const setupOf = (voice, overlays) => {
        const { html, scopeClass } = scopeOf(voice, overlays !== undefined);
        const now = () => {
            const grammar = grammarNow();
            const authorship = authorshipOf(voice);
            return {
                key: JSON.stringify(grammar), macrosKey: '', grammar, html, scopeClass, authorship, now, overlays: overlays ?? (() => []),
                macro: macroValuePieces(valuesOf(voice), () => null, t, authorshipLookup(authorship)),
                macroValue: valuesOf(voice).get,
                styles: voice.part === 'reasoning' ? REASONING_TEXT : MESSAGE_TEXT,
            };
        };
        return now();
    };

    /** @param {MessageVoice} voice */
    const valuesOf = ({ macros }) => {
        const { values = {}, about = {} } = macros ?? {};
        const aboutOf = (/** @type {string} */ name) => about[/** @type {'user' | 'char' | 'group'} */ (name.toLowerCase())];
        return {
            get: (/** @type {string} */ source) => values[source],
            about: (/** @type {string} */ name) => { const one = aboutOf(name); return typeof one === 'string' ? one : undefined; },
            people: (/** @type {string} */ name) => { const several = aboutOf(name); return Array.isArray(several) ? several : undefined; },
        };
    };

    return {
        /**
         * @param {HTMLElement} host
         * @param {MessageVoice} voice
         * @returns {import('@st/kit/host').UserTextReader}
         */
        reader(host, voice) {
            /** @type {readonly import('@st/kit/host').TextMark[]} */
            let marks = [];
            /** @type {Set<() => void>} */
            const listeners = new Set();
            /** @type {import('@pterror/interact-text/viewer').Overlay} */
            const marked = {
                ranges: () => marks.map(({ from, to }) => ({ from, to, class: 'match' })),
                watch(listener) {
                    listeners.add(listener);
                    return () => listeners.delete(listener);
                },
            };
            const drawn = () => textReader(setupOf(voice, () => [marked]), host);
            let reader = drawn();
            let source = '';
            const onAsked = (/** @type {MouseEvent} */ event) => {
                const button = event.target instanceof Element ? event.target.closest(`button[${OUTSIDE}]`) : null;
                if (!button) return;
                // Read by `editPosition`: the press isn't one on the text.
                event.preventDefault();
                for (const address of JSON.parse(button.getAttribute(OUTSIDE) ?? '[]')) askedFor.add(address);
                reader.element.remove();
                reader.stop();
                reader = drawn();
                reader.setText(source);
            };
            host.addEventListener('click', onAsked);
            return {
                show(text, shown) {
                    const changed = JSON.stringify(shown) !== JSON.stringify(marks);
                    marks = [...shown];
                    source = text;
                    reader.setText(text);
                    if (changed) for (const listener of listeners) listener();
                },
                pressed: (/** @type {MouseEvent} */ event) => editPosition(event, host),
                stop() {
                    host.removeEventListener('click', onAsked);
                    reader.stop();
                },
            };
        },

        /**
         * @param {HTMLElement} host
         * @param {import('@st/kit/host').UserTextEditing} editing
         * @param {MessageVoice} voice
         * @returns {import('@st/kit/host').UserTextEditorDrawn}
         */
        editor(host, { document, label, placeholder, find, at }, voice) {
            /** @type {import('./editor.js').ChatEditor | null} */
            let made = null;
            let stopped = false;
            const values = valuesOf(voice);
            void loadChatEditor().then(({ chatEditor }) => {
                if (stopped) return;
                made = chatEditor({
                    parent: host,
                    setup: setupOf(voice),
                    macroValue: values.get,
                    macroValues: { requestMacros: async () => false, about: values.about, people: values.people },
                    speaker: '',
                    person: () => null,
                    initial: document.read().text,
                    text: { get: document.read, watch: document.watch },
                    edit: () => document.edited(),
                    find,
                    label,
                    placeholder,
                });
                if (at !== undefined) {
                    made.place(at);
                    made.view.focus();
                }
            }).catch(failed);
            return {
                unincluded: () => made?.unincluded() ?? { text: '', changes: [] },
                shown: () => made?.view.state.doc.toString() ?? '',
                latest: () => made?.latest(),
                stop() {
                    stopped = true;
                    made?.stop();
                },
            };
        },

        /** @returns {boolean} whether the editor in focus shows suggestions, which take Enter and the arrow keys */
        suggesting: () => loadedChatEditor()?.focusedSuggesting() ?? false,
    };
}
