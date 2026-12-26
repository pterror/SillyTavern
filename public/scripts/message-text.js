import { loadChatEditor } from './chat-text/editors.js';
import { macroValuePieces } from './chat-text/macros.js';
import { chatHtmlPolicy } from './chat-text/policy.js';
import { MESSAGE_TEXT, editPosition, textReader } from './chat-text/surface.js';
import { cachedMacroSources, MacroValues, macroScopeKey, speakerScope, takeScopeMacroValues } from './macro-values.js';
import { withFilledAbout } from './macro-pill.js';
import { authorshipLookup, macroAuthorshipFrom } from './text-authorship.js';

/**
 * @typedef {import('./chat-text/surface.js').TextSetup} TextSetup
 */

/** @typedef {Parameters<import('/ui/entry.js').StartOptions['userText']>[2]} TextShowing */

/**
 * Page dependencies injected by `initMessageText`.
 * @typedef {object} MessageTextPage
 * @property {() => Record<string, any>} settings `power_user`.
 * @property {(macroName: string, options: { name?: string }) => import('./macro-pill.js').MacroPerson | null} macroPerson
 * @property {(text: string) => string} substituteNames Expands name macros in settings strings.
 * @property {() => TextShowing} showing How texts are shown that no page tab draws.
 * @property {() => void} mediaBlocked Called when external media was hidden.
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
 * @param {string} styleScope
 * @param {TextShowing} [showing]
 * @returns {import('@pterror/interact-markdown/rules').Html}
 */
const policyFor = (styleScope, showing) => chatHtmlPolicy({
    mediaAllowed: () => (showing ?? page.showing()).mediaAllowed([]),
    autoplay: () => (showing ?? page.showing()).autoplay(),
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
 * @param {string} className
 * @param {TextShowing} [showing]
 * @returns {StyleScope}
 */
const styleScope = (selector, className, showing) => ({ selector, html: policyFor(selector, showing), className });

let ownScopes = 0;

/**
 * @param {TextShowing} [showing] `MessageTextPage.showing` if left out
 * @returns {StyleScope} New unique scope confined to one host element, for text shown outside the chat.
 */
export function ownStyleScope(showing) {
    const className = `text-scope-${++ownScopes}`;
    return styleScope(`.${className} `, className, showing);
}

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
 * @returns {MacroValues}
 */
function speakerMacroValues(speaker, persona = null) {
    return new MacroValues(() => speakerScope({}, speaker, persona));
}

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

/**
 * @param {StyleScope} scope
 * @returns {Pick<TextSetup, 'html' | 'scopeClass'>}
 */
const scopedHtml = scope => ({ html: scope.html, ...(scope.className ? { scopeClass: scope.className } : {}) });

/**
 * @param {string | null} speaker
 * @param {MacroValues} values
 * @param {StyleScope} scope
 * @param {import('./text-authorship.js').MacroAuthorship | null} [authorship] Which ranges are model-generated (macros
 *   shown literally); null when all macros resolve from the scope.
 * @returns {TextSetup}
 */
function messageSetup(speaker, values, scope, authorship = null) {
    const grammar = grammarOptions(true);
    const valueReader = macroValueReader(values);
    return {
        key: JSON.stringify([grammar, authorship, scope.selector]),
        macrosKey: JSON.stringify([speaker, valuesKey(values)]),
        grammar,
        ...scopedHtml(scope),
        macro: macroValuePieces(valueReader, name => withFilledAbout(page.macroPerson(name, { name: speaker ?? '' }), name, valueReader.about), page.t, authorshipLookup(authorship)),
        macroValue: valueReader.get,
        authorship,
        styles: MESSAGE_TEXT,
        now: () => messageSetup(speaker, values, scope, authorship),
    };
}

/**
 * Macro values for a listed swipe: scoped to its speaker and persona, and to `card` if it has one, seeded with the
 * values the item was sent with.
 * @param {import('@st/swipes/protocol').SwipeVoice} voice
 * @returns {MacroValues}
 */
function swipeValues({ name, role, macros, authorship, card }) {
    const speaker = role === 'user' ? null : name;
    const persona = authorship?.persona ?? null;
    const values = card === null ? speakerMacroValues(speaker, persona) : new MacroValues(() => speakerScope({ avatar_url: card }, speaker, persona));
    takeScopeMacroValues(values.scope(), macros?.values, /** @type {import('./macro-values.js').MentionAbout | undefined} */ (macros?.about));
    return values;
}

/**
 * Read-only view of user text, drawn as chat draws a message: the new UI's `UserText`. A swipe's voice
 * (`SwipeVoice` in @st/swipes/protocol) reads as that swipe's speaker, with its macro values and authorship; without a
 * voice, as a message with no speaker. `show`'s marks are drawn as search matches.
 * @param {HTMLElement} host
 * @param {import('@st/protocol/voice').Voice | undefined} voice
 * @param {TextShowing} showing
 * @returns {import('@st/kit/host').UserTextReader}
 */
export function userTextReader(host, voice, showing) {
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
    const scope = ownStyleScope(showing);
    const values = swipe === undefined ? speakerMacroValues(null) : swipeValues(swipe);
    const authorship = swipe === undefined ? null : macroAuthorshipFrom(swipe.authorship);
    const speaker = swipe === undefined || swipe.role === 'user' ? null : swipe.name;
    /** @returns {TextSetup} */
    const setupNow = () => ({
        ...messageSetup(speaker, values, scope, authorship),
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
        pressed: (/** @type {MouseEvent} */ event) => editPosition(event, host),
        stop: reader.stop,
    };
}

/**
 * Editor of a shared document, drawn as chat edits a message: the new UI's `UserTextEditor`. A card's voice
 * (`CardVoice` in @st/character-editor/protocol: `{ card, kind }`) substitutes macros for that character and reads as
 * its kind; without a voice, as notes with no character.
 * @param {HTMLElement} host
 * @param {import('@st/kit/host').UserTextEditing} editing
 * @param {TextShowing} showing
 * @returns {import('@st/kit/host').UserTextEditorDrawn}
 */
export function userTextEditor(host, { document, voice, label, placeholder, find, at }, showing) {
    const { card = null, kind = 'notes' } = /** @type {{ card?: string, kind?: 'notes' | 'literal' | 'greeting' }} */ (voice ?? {});
    const values = card === null ? speakerMacroValues(null) : new MacroValues(() => ({ avatar_url: card }));
    const scope = ownStyleScope(showing);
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
        if (at !== undefined) {
            made.place(at);
            made.view.focus();
        }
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
 * `cachedMacroSources`, for requests whose response feeds `replaceMacroValues`.
 * @returns {{ scopes: ReturnType<typeof cachedMacroSources> } | undefined}
 */
export function displayedMessageMacros() {
    const scopes = cachedMacroSources();
    return scopes.length ? { scopes } : undefined;
}
