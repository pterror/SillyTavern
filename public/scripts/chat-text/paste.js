import { commands as cmCommands, markdownPaste, state as cmState, view as cmView } from '../../live-editor-lib.js';

const { StateEffect, StateField, Prec, Transaction, EditorState, Facet } = cmState;
const { EditorView, showTooltip, keymap } = cmView;
const { invertedEffects } = cmCommands;

/**
 * `markdown` is converted from the clipboard HTML, or a link when a URL is pasted over a selection.
 * @typedef {'plain' | 'markdown' | 'html'} PasteMode
 */

/** Menu and cycle order; the first mode with non-empty text is the default. */
const MODES = /** @type {readonly PasteMode[]} */ (['plain', 'markdown', 'html']);

const BARE_ADDRESS = /^(?:https?:\/\/|www\.)\S+$/iu;

/**
 * Paste picker state for the most recent paste.
 * @typedef {object} Choice
 * @property {number} from
 * @property {number} to
 * @property {PasteMode} mode currently inserted mode
 * @property {readonly PasteMode[]} modes available modes, in cycle order
 * @property {Partial<Record<PasteMode, string>>} texts inserted text per mode
 * @property {Partial<Record<PasteMode, string>>} labels
 * @property {string} title toggle button title
 * @property {boolean} menu whether the mode menu is open
 */

/** @type {import('@codemirror/state').StateEffectType<Choice | null>} */
export const setChoice = StateEffect.define({
    map: (value, mapping) => value && { ...value, from: mapping.mapPos(value.from, -1), to: mapping.mapPos(value.to, 1) },
});

/**
 * @param {Partial<Record<PasteMode, string>>} texts
 * @param {PasteMode} mode the inserted mode
 * @param {Partial<Record<PasteMode, string>>} labels
 * @param {string} title
 * @returns {Choice | null} null unless at least two modes insert different non-empty text; from/to are set later
 */
export function choiceFor(texts, mode, labels, title) {
    const modes = MODES.filter(candidate => (texts[candidate] ?? '') !== '');
    return new Set(modes.map(candidate => texts[candidate])).size < 2 ? null : { from: 0, to: 0, mode, modes, texts, labels, title, menu: false };
}

/**
 * @param {Partial<Record<PasteMode, string>>} texts
 * @returns {PasteMode} the first mode in {@link MODES} order with non-empty text, else `plain`
 */
export function firstMode(texts) {
    return MODES.find(mode => (texts[mode] ?? '') !== '') ?? 'plain';
}

/**
 * Escapes parentheses so the URL can be a markdown link destination.
 * @param {string} address
 */
const destination = address => address.replaceAll('(', '%28').replaceAll(')', '%29');

/**
 * Replaces the pasted range with the text for mode.
 * @param {Pick<EditorView, 'state' | 'dispatch'>} view
 * @param {PasteMode} mode
 * @returns {boolean} false if there is no active choice or mode has no text
 */
export function switchPaste(view, mode) {
    const choice = view.state.field(choiceField, false);
    const text = choice?.texts[mode];
    if (!choice || text === undefined) return false;
    const to = choice.from + text.length;
    view.dispatch({
        changes: { from: choice.from, to: choice.to, insert: text },
        selection: { anchor: to },
        effects: setChoice.of({ ...choice, to, mode, menu: false }),
        scrollIntoView: true,
        userEvent: 'input.paste',
    });
    return true;
}

/**
 * @param {import('@codemirror/state').EditorState} state
 * @returns {boolean} whether a paste choice is active
 */
export function hasPasteChoice(state) {
    return Boolean(state.field(choiceField, false));
}

/**
 * @param {Pick<EditorView, 'state' | 'dispatch'>} view
 * @returns {boolean} false if no paste choice is active
 */
export function cyclePaste(view) {
    const choice = view.state.field(choiceField, false);
    if (!choice) return false;
    return switchPaste(view, choice.modes[(choice.modes.indexOf(choice.mode) + 1) % choice.modes.length]);
}

/**
 * Closes the menu if open, otherwise the picker.
 * @param {Pick<EditorView, 'state' | 'dispatch'>} view
 * @returns {boolean} false if no picker is shown
 */
export function dismissPaste(view) {
    const choice = view.state.field(choiceField, false);
    if (!choice) return false;
    view.dispatch({ effects: setChoice.of(choice.menu ? { ...choice, menu: false } : null), annotations: Transaction.addToHistory.of(false) });
    return true;
}

/** The cycle shortcut in `aria-keyshortcuts` form; the page's command bindings supply it. */
const pasteShortcut = Facet.define({
    /** @param {readonly (() => string | undefined)[]} values */
    combine: values => values[0] ?? (() => undefined),
});

/** @type {import('@codemirror/state').StateField<Choice | null>} */
const choiceField = StateField.define({
    create: () => null,
    update(value, tr) {
        for (const effect of tr.effects) {
            if (effect.is(setChoice)) return effect.value;
        }
        return tr.docChanged ? null : value;
    },
    provide: field => showTooltip.from(field, choice => choice && ({
        pos: choice.to,
        above: false,
        strictSide: false,
        arrow: false,
        create: view => ({ dom: pickerDom(view, choice) }),
    })),
});

/**
 * @param {EditorView} view
 * @param {Choice} choice
 * @returns {HTMLElement}
 */
function pickerDom(view, choice) {
    const dom = document.createElement('div');
    dom.className = 'paste-picker';
    dom.addEventListener('mousedown', event => event.preventDefault());
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'paste-picker-toggle';
    toggle.title = choice.title;
    toggle.setAttribute('aria-haspopup', 'menu');
    toggle.setAttribute('aria-expanded', String(choice.menu));
    const shortcut = view.state.facet(pasteShortcut)();
    if (shortcut) toggle.setAttribute('aria-keyshortcuts', shortcut);
    const paste = document.createElement('i');
    paste.className = 'fa-solid fa-paste';
    const caret = document.createElement('i');
    caret.className = 'fa-solid fa-caret-down';
    paste.setAttribute('aria-hidden', 'true');
    caret.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.className = 'paste-picker-mode';
    label.textContent = choice.labels[choice.mode] ?? '';
    toggle.append(paste, label, caret);
    toggle.addEventListener('click', () => {
        const current = view.state.field(choiceField, false);
        if (current) view.dispatch({ effects: setChoice.of({ ...current, menu: !current.menu }), annotations: Transaction.addToHistory.of(false) });
    });
    dom.append(toggle);
    if (choice.menu) {
        const menu = document.createElement('div');
        menu.className = 'paste-picker-menu';
        menu.setAttribute('role', 'menu');
        for (const mode of choice.modes) {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'paste-picker-item';
            item.dataset['mode'] = mode;
            item.setAttribute('role', 'menuitemradio');
            item.setAttribute('aria-checked', String(mode === choice.mode));
            item.textContent = choice.labels[mode] ?? '';
            item.addEventListener('click', () => switchPaste(view, mode));
            menu.append(item);
        }
        dom.append(menu);
    }
    return dom;
}

/**
 * A bare URL pasted over a single-line selection inserts the URL, and the picker offers `[selection](url)` instead.
 * @param {import('../macro-pill.js').Translate} t
 * @param {(choice: Choice | null) => void} offer receives the pending choice
 */
function addressOverSelection(t, offer) {
    return EditorView.domEventHandlers({
        paste(event, view) {
            const pasted = (event.clipboardData?.getData('text/plain') ?? '').trim();
            const range = view.state.selection.main;
            const selected = view.state.sliceDoc(range.from, range.to);
            if (range.empty || !BARE_ADDRESS.test(pasted) || selected.includes('\n')) return false;
            event.preventDefault();
            const texts = { plain: pasted, markdown: `[${selected}](${destination(pasted)})` };
            const mode = firstMode(texts);
            const insert = texts[mode];
            offer(choiceFor(texts, mode, { plain: t`Text only`, markdown: t`As link` }, t`Paste options`));
            view.dispatch({
                changes: { from: range.from, to: range.to, insert },
                selection: { anchor: range.from + insert.length },
                scrollIntoView: true,
                userEvent: 'input.paste',
            });
            return true;
        },
    });
}

/**
 * Pastes plain text by default, like a textarea (markdown if the clipboard has no plain text). When modes differ, a
 * picker lets the user switch to markdown converted from the HTML, the sanitized HTML, or a link for a URL pasted over a
 * selection. The picker closes on the next doc change; Escape dismisses it, and a page-bound key cycles modes.
 * @param {object} options
 * @param {(markdown: string) => string} options.shows the visible text of markdown, as the editor renders it
 * @param {() => string | undefined} [options.shortcut] cycle key in `aria-keyshortcuts` form
 * @param {(html: string) => string} options.clean sanitizes pasted HTML
 * @param {import('../macro-pill.js').Translate} options.t
 * @returns {import('@codemirror/state').Extension}
 */
export function pastePicker({ shows, clean, t, shortcut }) {
    /** @type {Choice | null} */
    let pending = null;
    const labels = { plain: t`Text only`, markdown: t`Keep formatting`, html: t`Keep as HTML` };
    return [
        choiceField,
        ...(shortcut ? [pasteShortcut.of(shortcut)] : []),
        addressOverSelection(t, choice => { pending = choice; }),
        markdownPaste({
            visibleText: shows,
            choose({ html, markdown, plain }) {
                const texts = { plain, markdown, html: clean(html).trim() };
                const mode = firstMode(texts);
                pending = choiceFor(texts, mode, labels, t`Paste options`);
                return texts[mode];
            },
        }),
        EditorState.transactionExtender.of((tr) => {
            if (!pending || !tr.isUserEvent('input.paste')) return null;
            const choice = pending;
            pending = null;
            let range = null;
            tr.changes.iterChanges((_fromA, _toA, fromB, toB) => { range ??= { from: fromB, to: toB }; });
            return range && choice ? { effects: setChoice.of({ ...choice, ...range }) } : null;
        }),
        invertedEffects.of((tr) => {
            /** @type {import('@codemirror/state').StateEffect<Choice | null>[]} */
            const inverted = [];
            for (const effect of tr.effects) {
                if (effect.is(setChoice)) inverted.push(setChoice.of(tr.startState.field(choiceField, false) ?? null));
            }
            return inverted;
        }),
        Prec.highest(keymap.of([{ key: 'Escape', run: dismissPaste }])),
    ];
}
