import { invertedEffects } from '@codemirror/commands';
import { EditorState, Prec, StateEffect, StateField, Transaction } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import { EditorView, keymap, showTooltip } from '@codemirror/view';
import { markdownPaste } from '@pterror/interact-markdown/paste';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import DOMPurify from 'dompurify';

/**
 * `markdown`: converted from the clipboard's HTML, or a link when an address is pasted over a selection. In the order
 * of the menu; the first that has text is what a paste puts in.
 */
const MODES = ['plain', 'markdown', 'html'] as const;
type Mode = (typeof MODES)[number];
type Texts = Partial<Record<Mode, string>>;
type Labels = Partial<Record<Mode, Text>>;

/** How the last paste can be kept. */
export type Choice = {
    readonly from: number;
    readonly to: number;
    /** What is in the text now. */
    readonly mode: Mode;
    readonly modes: readonly Mode[];
    readonly texts: Texts;
    readonly labels: Labels;
    readonly isMenuOpen: boolean;
};

type View = Pick<EditorView, 'state' | 'dispatch'>;

const BARE_ADDRESS = /^(?:https?:\/\/|www\.)\S+$/iu;

/** `address` as a markdown link can have it. */
const destination = (address: string): string => address.replaceAll('(', '%28').replaceAll(')', '%29');

const setChoice = StateEffect.define<Choice | null>({
    map: (value, mapping) =>
        value && { ...value, from: mapping.mapPos(value.from, -1), to: mapping.mapPos(value.to, 1) },
});

const WITHOUT_HISTORY = Transaction.addToHistory.of(false);

/** What a paste puts in, and the choice it leaves; null unless two ways put in different text. */
export function pasted(texts: Texts, labels: Labels): { insert: string; choice: Choice | null } {
    const modes = MODES.filter((mode) => (texts[mode] ?? '') !== '');
    const mode = modes[0] ?? 'plain';
    const isOpen = new Set(modes.map((each) => texts[each])).size > 1;
    return {
        insert: texts[mode] ?? '',
        choice: isOpen ? { from: 0, to: 0, mode, modes, texts, labels, isMenuOpen: false } : null,
    };
}

export type Paste = {
    readonly extension: Extension;
    /** Keeps the last paste the next way. */
    readonly cycle: (view: View) => boolean;
    readonly hasChoice: (state: EditorState) => boolean;
};

/**
 * Pastes plain text, like a text area, and offers to keep it otherwise: as the markdown its HTML converts to, as that
 * HTML, or as a link for an address pasted over a selection. The offer ends with the next change of the text, or with
 * Escape. `shows`: what a markdown source reads as. `keys`: those of `cycle`, as `aria-keyshortcuts` has them.
 */
export function pastes(options: {
    shows: (markdown: string) => string;
    keys: () => string | undefined;
    t: (text: Text) => string;
}): Paste {
    const { shows, keys, t } = options;
    let pending: Choice | null = null;

    const choiceField = StateField.define<Choice | null>({
        create: () => null,
        update(value, tr) {
            for (const effect of tr.effects) if (effect.is(setChoice)) return effect.value;
            return tr.docChanged ? null : value;
        },
        provide: (field) =>
            showTooltip.from(
                field,
                (choice) =>
                    choice && {
                        pos: choice.to,
                        above: false,
                        strictSide: false,
                        arrow: false,
                        create: (view) => ({ dom: picker(view, choice) }),
                    },
            ),
    });
    const choiceIn = (state: EditorState): Choice | null => state.field(choiceField, false) ?? null;

    const keep = (view: View, mode: Mode): boolean => {
        const choice = choiceIn(view.state);
        const insert = choice?.texts[mode];
        if (choice === null || insert === undefined) return false;
        const to = choice.from + insert.length;
        view.dispatch({
            changes: { from: choice.from, to: choice.to, insert },
            selection: { anchor: to },
            effects: setChoice.of({ ...choice, to, mode, isMenuOpen: false }),
            scrollIntoView: true,
            userEvent: 'input.paste',
        });
        return true;
    };

    const dismiss = (view: View): boolean => {
        const choice = choiceIn(view.state);
        if (choice === null) return false;
        const next = choice.isMenuOpen ? { ...choice, isMenuOpen: false } : null;
        view.dispatch({ effects: setChoice.of(next), annotations: WITHOUT_HISTORY });
        return true;
    };

    const icon = (name: string): HTMLElement => {
        const made = document.createElement('i');
        made.className = `fa-solid ${name}`;
        made.ariaHidden = 'true';
        return made;
    };
    const wordsFor = ({ labels }: Choice, mode: Mode): string => {
        const label = labels[mode];
        return label === undefined ? '' : t(label);
    };

    const picker = (view: EditorView, choice: Choice): HTMLElement => {
        const dom = document.createElement('div');
        dom.className = 'paste-picker';
        // Keeps the focus in the editor.
        dom.addEventListener('mousedown', (event) => {
            event.preventDefault();
        });
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'paste-picker-toggle';
        toggle.title = t(text`Paste options`);
        toggle.ariaHasPopup = 'menu';
        toggle.ariaExpanded = String(choice.isMenuOpen);
        const shortcut = keys();
        if (shortcut !== undefined) toggle.setAttribute('aria-keyshortcuts', shortcut);
        const label = document.createElement('span');
        label.className = 'paste-picker-mode';
        label.textContent = wordsFor(choice, choice.mode);
        toggle.append(icon('fa-paste'), label, icon('fa-caret-down'));
        toggle.addEventListener('click', () => {
            const now = choiceIn(view.state);
            if (now === null) return;
            const effects = setChoice.of({ ...now, isMenuOpen: !now.isMenuOpen });
            view.dispatch({ effects, annotations: WITHOUT_HISTORY });
        });
        dom.append(toggle);
        if (!choice.isMenuOpen) return dom;
        const menu = document.createElement('div');
        menu.className = 'paste-picker-menu';
        menu.role = 'menu';
        for (const mode of choice.modes) {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'paste-picker-item';
            item.dataset['mode'] = mode;
            item.role = 'menuitemradio';
            item.ariaChecked = String(mode === choice.mode);
            item.textContent = wordsFor(choice, mode);
            item.addEventListener('click', () => keep(view, mode));
            menu.append(item);
        }
        dom.append(menu);
        return dom;
    };

    const addressOverSelection = EditorView.domEventHandlers({
        paste(event, view) {
            const address = (event.clipboardData?.getData('text/plain') ?? '').trim();
            const { from, to, empty } = view.state.selection.main;
            const selected = view.state.sliceDoc(from, to);
            if (empty || !BARE_ADDRESS.test(address) || selected.includes('\n')) return false;
            event.preventDefault();
            const { insert, choice } = pasted(
                { plain: address, markdown: `[${selected}](${destination(address)})` },
                { plain: text`Text only`, markdown: text`As link` },
            );
            pending = choice;
            view.dispatch({
                changes: { from, to, insert },
                selection: { anchor: from + insert.length },
                scrollIntoView: true,
                userEvent: 'input.paste',
            });
            return true;
        },
    });

    return {
        hasChoice: (state) => choiceIn(state) !== null,
        cycle(view) {
            const choice = choiceIn(view.state);
            const next = choice?.modes[(choice.modes.indexOf(choice.mode) + 1) % choice.modes.length];
            return next !== undefined && keep(view, next);
        },
        extension: [
            choiceField,
            addressOverSelection,
            markdownPaste({
                visibleText: shows,
                choose({ html, markdown, plain }) {
                    const { insert, choice } = pasted(
                        { plain, markdown, html: DOMPurify.sanitize(html).trim() },
                        { plain: text`Text only`, markdown: text`Keep formatting`, html: text`Keep as HTML` },
                    );
                    pending = choice;
                    return insert;
                },
            }),
            EditorState.transactionExtender.of((tr) => {
                const choice = pending;
                if (choice === null || !tr.isUserEvent('input.paste')) return null;
                pending = null;
                const ranges: { from: number; to: number }[] = [];
                tr.changes.iterChanges((_fromA, _toA, from, to) => ranges.push({ from, to }));
                const [range] = ranges;
                return range === undefined ? null : { effects: setChoice.of({ ...choice, ...range }) };
            }),
            invertedEffects.of((tr) =>
                tr.effects
                    .filter((effect) => effect.is(setChoice))
                    .map(() => setChoice.of(tr.startState.field(choiceField, false) ?? null)),
            ),
            Prec.highest(keymap.of([{ key: 'Escape', run: dismiss }])),
        ],
    };
}
