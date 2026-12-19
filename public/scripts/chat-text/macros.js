import { lookChanged, state as cmState, syntaxTree, view as cmView, walk } from '../../live-editor-lib.js';
import { macroDescription, macroPeopleCards, macroPersonCard, macroPill, macroPillContent, macroTooltipAttributes, memberPeople, withFilledAbout } from '../macro-pill.js';

/** @typedef {import('../text-authorship.js').AuthorshipLookup} AuthorshipLookup */

const { StateEffect, StateField } = cmState;
const { EditorView, ViewPlugin, showTooltip } = cmView;

/**
 * @typedef {import('@pterror/interact-editor/look').Piece} Piece
 * @typedef {import('../macro-pill.js').MacroPerson} MacroPerson
 */

/**
 * @typedef {object} MacroValueSource
 * @property {(source: string) => string | null | undefined} get a macro's value; undefined if not yet fetched
 * @property {(macroName: string) => string | undefined} about a mention's description; undefined if not yet fetched
 * @property {(macroName: string) => { avatar: string, name: string, about: string }[] | undefined} [people] group
 *   members for a macro that names a group; undefined for a single person or if not yet fetched
 */

/**
 * @param {MacroValueSource} values
 * @param {string | undefined} name macro name
 * @returns {MacroPerson[] | null} group members for the pill; null if the macro names one person
 */
const groupPeople = (values, name) => (name ? memberPeople(values.people?.(name)) : null);

/**
 * @param {string} source
 * @returns {Piece} the macro rendered as its source text
 */
function literalMacroPiece(source) {
    const piece = {
        same: (/** @type {Piece} */ other) => 'literal' in other && 'source' in other && other.source === source,
        source,
        literal: true,
        draw() {
            const made = document.createElement('span');
            made.textContent = source;
            return made;
        },
    };
    return piece;
}

/**
 * @param {string} source
 * @returns {string | undefined}
 */
function macroNameOf(source) {
    const inner = source.slice(2).trimStart();
    return inner.startsWith('//') ? '//' : /^[^a-zA-Z]{0,3}([a-zA-Z][\w-]*)/.exec(inner)?.[1];
}

/**
 * Reader-surface pieces: name macros render as their value, mentions with the person's card on hover. Macros in
 * model-written text (authorship.literal) render as source. `same` ignores the value, so a redraw is needed when values
 * change.
 * @param {MacroValueSource} values
 * @param {(macroName: string) => MacroPerson | null} person
 * @param {import('../macro-pill.js').Translate} t
 * @param {AuthorshipLookup} [authorship]
 * @returns {(source: string, from: number) => Piece}
 */
export function macroValuePieces(values, person, t, authorship) {
    return (source, from) => {
        if (authorship?.literal(from, from + source.length)) return literalMacroPiece(source);
        const name = macroNameOf(source);
        return {
            same: other => 'source' in other && other.source === source && !('literal' in other),
            source,
            draw() {
                const macro = { source, name, value: values.get(source) };
                const displayedPerson = macroPillContent(macro, t).kind === 'mention' && name ? withFilledAbout(person(name), name, values.about) : null;
                const pill = macroPill(macro, { t, person: displayedPerson, people: groupPeople(values, name) });
                pill.classList.add('macro-value');
                return pill;
            },
        };
    };
}

/**
 * Editor pills: each macro is one atomic token showing its value, or its kind if the value is unknown. Returns undefined
 * (render as source) when rawMacros(), when opened(from), or for model-written text.
 * @param {MacroValueSource} values
 * @param {(macroName: string) => MacroPerson | null} person
 * @param {import('../macro-pill.js').Translate} t
 * @param {() => boolean} rawMacros
 * @param {(from: number) => boolean} [opened] whether the macro at from is open for source editing
 * @param {() => AuthorshipLookup | undefined} [authorship]
 * @returns {(source: string, from: number) => Piece | undefined}
 */
export function macroPills(values, person, t, rawMacros, opened = () => false, authorship = () => undefined) {
    return (source, from) => {
        const at = authorship();
        if (rawMacros() || opened(from) || at?.literal(from, from + source.length)) return undefined;
        const value = values.get(source);
        const name = macroNameOf(source);
        const macro = { source, name, value };
        const displayedPerson = macroPillContent(macro, t).kind === 'mention' && name ? withFilledAbout(person(name), name, values.about) : null;
        const people = groupPeople(values, name);
        return {
            same: other => 'source' in other && other.source === source && 'value' in other && other.value === value
                && JSON.stringify('people' in other ? other.people : null) === JSON.stringify(people),
            source,
            value,
            people,
            draw: () => macroPill(macro, { t, compact: true, person: displayedPerson, people }),
        };
    };
}

/**
 * Fills the cursor tooltip: person or group cards for mentions, otherwise the source, the description and the pill's
 * note (or label, for value macros).
 * @param {HTMLElement} dom
 * @param {string} source
 * @param {MacroValueSource} values
 * @param {(macroName: string) => MacroPerson | null} person
 * @param {import('../macro-pill.js').Translate} t
 */
function fillMacroDetails(dom, source, values, person, t) {
    const name = macroNameOf(source);
    const macro = { source, name, value: values.get(source) };
    const { kind, label, note } = macroPillContent(macro, t, true);
    const colors = macroTooltipAttributes(macro, { t, compact: true });
    for (const attribute of ['data-macro-name', 'data-macro-category']) {
        if (attribute in colors) dom.setAttribute(attribute, colors[attribute]);
        else dom.removeAttribute(attribute);
    }
    const people = groupPeople(values, name);
    if (people?.length) {
        dom.replaceChildren(...macroPeopleCards(people, source), ...macroDescription(name));
        return;
    }
    const displayedPerson = kind === 'mention' && name ? withFilledAbout(person(name), name, values.about) : null;
    if (displayedPerson) {
        dom.replaceChildren(macroPersonCard(displayedPerson, source), ...macroDescription(name));
        return;
    }
    const code = document.createElement('code');
    code.textContent = source;
    dom.replaceChildren(code, ...macroDescription(name));
    const line = kind === 'value' ? note || label : note;
    if (line) {
        const text = document.createElement('div');
        text.textContent = line;
        dom.append(text);
    }
}

/** Only the focused editor shows the cursor tooltip. */
const focused = StateEffect.define();

/**
 * @param {import('@codemirror/state').EditorState} state
 * @returns {{ from: number, to: number } | null} the macro at an empty selection's head
 */
function macroAtCursor(state) {
    const { empty, head } = state.selection.main;
    return empty ? macroAt(state, head) : null;
}

/**
 * Tooltip describing the macro at the cursor. Shown above the cursor so it doesn't collide with suggestions; hidden for
 * model-written text.
 * @param {MacroValueSource} values
 * @param {(macroName: string) => MacroPerson | null} person
 * @param {import('../macro-pill.js').Translate} t
 * @param {() => AuthorshipLookup | undefined} [authorship]
 * @returns {import('@codemirror/state').Extension}
 */
export function macroCursorTooltip(values, person, t, authorship = () => undefined) {
    const hasFocus = StateField.define({
        create: () => false,
        update: (value, tr) => tr.effects.reduce((now, effect) => (effect.is(focused) ? effect.value : now), value),
    });
    /** @param {import('@codemirror/view').EditorView} view */
    const create = (view) => {
        const dom = document.createElement('div');
        dom.className = 'macro-tooltip macro-cursor-tooltip';
        let renderedKey = '';
        /** @param {import('@codemirror/state').EditorState} state */
        const draw = (state) => {
            const macro = macroAtCursor(state);
            if (!macro) return;
            const source = state.sliceDoc(macro.from, macro.to);
            const key = JSON.stringify([source, values.get(source), values.about(macroNameOf(source) ?? ''), values.people?.(macroNameOf(source) ?? '')]);
            if (key === renderedKey) return;
            renderedKey = key;
            fillMacroDetails(dom, source, values, person, t);
        };
        draw(view.state);
        return { dom, update: update => draw(update.state) };
    };
    return [
        hasFocus,
        EditorView.focusChangeEffect.of((_state, focusing) => focused.of(focusing)),
        showTooltip.compute([hasFocus, 'selection', 'doc'], (state) => {
            const macro = state.field(hasFocus) ? macroAtCursor(state) : null;
            if (macro && authorship()?.literal(macro.from, macro.to)) return null;
            return macro && { pos: state.selection.main.head, above: true, strictSide: false, arrow: false, create };
        }),
    ];
}

/**
 * @param {import('@codemirror/state').EditorState} state
 * @param {number} pos
 * @returns {{ from: number, to: number } | null} the Macro node touching pos on either side
 */
function macroAt(state, pos) {
    const tree = syntaxTree(state);
    for (const side of /** @type {const} */ ([-1, 1])) {
        for (let node = tree.resolveInner(pos, side); node.parent; node = node.parent) {
            if (node.name === 'Macro') return { from: node.from, to: node.to };
        }
    }
    return null;
}

const openSource = StateEffect.define();

/** Macro opened for source editing; cleared once the cursor leaves it. */
const openedMacro = StateField.define({
    /** @returns {{ from: number, to: number } | null} */
    create: () => null,
    update(opened, tr) {
        for (const effect of tr.effects) {
            if (effect.is(openSource)) return effect.value;
        }
        if (!opened) return null;
        const from = tr.changes.mapPos(opened.from, -1);
        const to = tr.changes.mapPos(opened.to, 1);
        const head = tr.newSelection.main.head;
        return head < from || head > to ? null : { from, to };
    },
});

/**
 * Double-clicking a `.macro-pill` opens the macro for source editing until the cursor leaves it.
 * @param {() => import('@codemirror/view').EditorView} viewOf
 * @param {() => void} redraw re-renders the pills; called when the macro closes
 * @returns {{ extension: import('@codemirror/state').Extension, isOpen: (from: number) => boolean }}
 */
export function openableMacros(viewOf, redraw) {
    const redrawn = ViewPlugin.fromClass(class {
        /** @param {import('@codemirror/view').ViewUpdate} update */
        update(update) {
            if (update.startState.field(openedMacro) !== update.state.field(openedMacro) && update.state.field(openedMacro) === null) {
                queueMicrotask(redraw);
            }
        }
    });
    const open = EditorView.domEventHandlers({
        dblclick(event, view) {
            const pill = event.target instanceof Element ? event.target.closest('.macro-pill') : null;
            if (!pill) return false;
            const macro = macroAt(view.state, view.posAtDOM(pill));
            if (!macro) return false;
            view.dispatch({ effects: [openSource.of(macro), lookChanged.of(undefined)], selection: { anchor: macro.to - 2 } });
            event.preventDefault();
            return true;
        },
    });
    return {
        extension: [openedMacro, redrawn, open],
        isOpen(from) {
            const opened = viewOf()?.state.field(openedMacro, false);
            return opened?.from === from;
        },
    };
}

/**
 * @typedef {object} MacroValueRequester
 * @property {(sources: string[]) => Promise<boolean>} requestMacros fetches values; resolves true if any display changed
 * @property {(sources: string[]) => Promise<boolean>} [refresh] refetches already-known values; resolves true if any
 *   changed
 * @property {(macroName: string) => string | undefined} [about] see MacroValueSource.about
 * @property {(macroName: string) => { avatar: string, name: string, about: string }[] | undefined} [people] see
 *   MacroValueSource.people
 */

/**
 * Batches value requests for macros without a value: those present at startup, and those added by edits, ASK_DELAY ms
 * after the last edit. REFRESH_DELAY ms after an edit, refreshes all macros, since values may depend on the text.
 * Each source is requested at most once per editor.
 * @param {object} options
 * @param {MacroValueSource} options.values
 * @param {MacroValueRequester} options.requester
 * @param {() => void} options.redraw re-renders the pills
 * @returns {import('@codemirror/state').Extension}
 */
export function macroValueRequests({ values, requester, redraw }) {
    return ViewPlugin.fromClass(class {
        /** @param {import('@codemirror/view').EditorView} view */
        constructor(view) {
            this.view = view;
            /** @type {Set<string>} */
            this.sources = new Set();
            /** @type {Set<string>} */
            this.requestedSources = new Set();
            this.stopped = false;
            this.asking = setTimeout(() => this.ask(), 0);
            this.refreshing = 0;
            this.collect(0, view.state.doc.length);
        }

        /** @param {import('@codemirror/view').ViewUpdate} update */
        update(update) {
            if (!update.docChanged) return;
            update.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => this.collect(fromB, toB));
            clearTimeout(this.asking);
            this.asking = setTimeout(() => this.ask(), ASK_DELAY);
            if (requester.refresh) {
                clearTimeout(this.refreshing);
                this.refreshing = setTimeout(() => void requester.refresh?.(this.macroSources()).then(changed => changed && !this.stopped && redraw()), REFRESH_DELAY);
            }
        }

        /**
         * @param {number} from
         * @param {number} to
         */
        collect(from, to) {
            const { state } = this.view;
            walk(syntaxTree(state).topNode, from, to, node => {
                if (node.name !== 'Macro') return true;
                this.sources.add(state.sliceDoc(node.from, node.to));
                return false;
            });
        }

        /** @returns {string[]} distinct macro sources in the whole document */
        macroSources() {
            const { state } = this.view;
            /** @type {Set<string>} */
            const textSources = new Set();
            walk(syntaxTree(state).topNode, 0, state.doc.length, node => {
                if (node.name !== 'Macro') return true;
                textSources.add(state.sliceDoc(node.from, node.to));
                return false;
            });
            return [...textSources];
        }

        ask() {
            const missing = [...this.sources].filter(source => values.get(source) === undefined && !this.requestedSources.has(source));
            this.sources.clear();
            if (missing.length === 0) return;
            for (const source of missing) this.requestedSources.add(source);
            void requester.requestMacros(missing).then(learned => learned && !this.stopped && redraw());
        }

        destroy() {
            this.stopped = true;
            clearTimeout(this.asking);
            clearTimeout(this.refreshing);
        }
    });
}

/** Milliseconds. */
const ASK_DELAY = 300;
const REFRESH_DELAY = 2000;
