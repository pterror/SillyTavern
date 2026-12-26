import { memberPeople } from '../macro-pill.js';
import { nameMacroOf, nameMacrosIn } from '../name-macros.js';
import { authorshipLookup } from '../text-authorship.js';
import { loadChatEditor, loadedChatEditor } from './editors.js';
import { entryNameRanges } from './entry-names.js';
import { fadeIn } from './fade-in.js';
import { macroValuePieces } from './macros.js';
import { OUTSIDE, chatHtmlPolicy } from './policy.js';
import { MESSAGE_TEXT, REASONING_TEXT, editPosition, renderedText, textReader } from './surface.js';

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
 * @property {() => boolean} streamFadesIn whether what is added to a reply being written fades in
 * @property {(error: unknown) => void} failed called when the editor couldn't be loaded
 * @property {import('/ui/entry.js').NewUi['names']['inline']} inlineName
 * @property {import('../macro-pill.js').Translate} t
 */

/**
 * Values of name macros in a text, and who they stand for; null when they couldn't be had.
 * @typedef {(written: NonNullable<MessageVoice['written']>, sources: string[]) => Promise<NonNullable<MessageVoice['macros']> | null>} NameValues
 */

/** The macros that `@` suggests, by the names they stand for. */
const SUGGESTED = ['{{user}}', '{{char}}'];

/**
 * @param {import('@st/protocol/voice').Voice | undefined} voice
 * @returns {MessageVoice | null} null for another feature's voice
 */
export function messageVoiceOf(voice) {
    const given = /** @type {Partial<MessageVoice> | undefined} */ (/** @type {unknown} */ (voice));
    return given?.chat === undefined ? null : /** @type {MessageVoice} */ (given);
}

/** @param {MessageDrawingOptions} options */
export function messageDrawing({ settings, substituteNames, mediaAllowed, autoplay, streamFadesIn, failed, inlineName, t }) {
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
     * @param {ReturnType<typeof valuesOf>} [values]
     * @returns {TextSetup}
     */
    const setupOf = (voice, overlays, values = valuesOf(voice)) => {
        const { html, scopeClass } = scopeOf(voice, overlays !== undefined);
        const now = () => {
            const grammar = grammarNow();
            const authorship = authorshipOf(voice);
            return {
                key: JSON.stringify(grammar), macrosKey: '', grammar, html, scopeClass, authorship, now, overlays: overlays ?? (() => []),
                macro: macroValuePieces(values, values.person, t, authorshipLookup(authorship)),
                macroValue: values.get,
                styles: voice.part === 'reasoning' ? REASONING_TEXT : MESSAGE_TEXT,
            };
        };
        return now();
    };

    /** @param {MessageVoice} voice */
    const valuesOf = ({ macros }) => {
        const values = { ...macros?.values };
        /** @type {import('../macro-values.js').MentionAbout} */
        const about = Object.assign({}, macros?.about);
        const aboutOf = (/** @type {string} */ name) => about[/** @type {'user' | 'char' | 'group'} */ (name.toLowerCase())];
        return {
            get: (/** @type {string} */ source) => values[source],
            about: (/** @type {string} */ name) => { const one = aboutOf(name); return typeof one === 'string' ? one : undefined; },
            people: (/** @type {string} */ name) => { const several = aboutOf(name); return Array.isArray(several) ? several : undefined; },
            /**
             * @param {string} macroName
             * @returns {import('../macro-pill.js').MacroPerson | null}
             */
            person(macroName) {
                const name = Object.entries(values).find(([source]) => nameMacroOf(source) === macroName.toLowerCase())?.[1];
                if (!name) return null;
                const avatar = about.avatars?.[/** @type {'user' | 'char'} */ (macroName.toLowerCase())];
                return avatar === undefined ? { name, avatarUrl: '', about: '' } : memberPeople([{ avatar, name, about: '' }])?.[0] ?? null;
            },
            /**
             * @param {NonNullable<MessageVoice['macros']>} learned
             * @returns {boolean} whether that changed anything
             */
            learn(learned) {
                const before = JSON.stringify([values, about]);
                Object.assign(values, learned.values);
                Object.assign(about, learned.about);
                return JSON.stringify([values, about]) !== before;
            },
        };
    };

    return {
        /**
         * @param {string} avatar the card's, whose preferences say whether its styles load from other sites
         * @param {string} notes the card's creator's notes
         * @returns {string} what the `<style>` in them says, for the whole app
         */
        cardStyles(avatar, notes) {
            const html = chatHtmlPolicy({ mediaAllowed: () => mediaAllowed([avatar]), autoplay: () => false, styleScope: '' });
            const now = () => ({ key: '', macrosKey: '', grammar: {}, html, macro: () => null, macroValue: () => undefined, styles: MESSAGE_TEXT, now });
            return [...renderedText(notes, now()).querySelectorAll('style')].map(style => style.textContent).join('\n');
        },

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
            let source = '';
            /** @type {import('@pterror/interact-text/viewer').Overlay} */
            const entries = {
                ranges: () => entryNameRanges(source, voice.entries ?? [], inlineName),
                watch: () => () => {},
            };
            const fade = fadeIn();
            // What is there when the text is first drawn wasn't added to it.
            let isDrawn = false;
            const drawn = () => textReader(setupOf(voice, () => [entries, marked, fade]), host);
            let reader = drawn();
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
                    if (isDrawn && voice.streamed && streamFadesIn()) {
                        let same = 0;
                        while (same < source.length && source[same] === text[same]) same++;
                        fade.added(same, text.length);
                    }
                    isDrawn = true;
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
         * @param {NameValues} nameValues
         * @returns {import('@st/kit/host').UserTextEditorDrawn}
         */
        editor(host, { document, label, placeholder, find, at }, voice, nameValues) {
            /** @type {import('./editor.js').ChatEditor | null} */
            let made = null;
            let stopped = false;
            const values = valuesOf(voice);
            const ask = async (/** @type {string[]} */ sources) => {
                const all = [...new Set([...SUGGESTED, ...sources])];
                const learned = voice.written && await nameValues(voice.written, all);
                return learned ? values.learn(learned) : false;
            };
            // Who the names stand for can change while the user is elsewhere on the page.
            host.addEventListener('focusin', async () => {
                if (await ask(nameMacrosIn(document.read().text)) && !stopped) made?.redraw();
            });
            void loadChatEditor().then(({ chatEditor }) => {
                if (stopped) return;
                made = chatEditor({
                    parent: host,
                    setup: setupOf(voice, undefined, values),
                    macroValue: values.get,
                    macroValues: { requestMacros: ask, refresh: ask, about: values.about, people: values.people },
                    speaker: '',
                    person: values.person,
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
