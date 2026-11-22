import { elementSetup } from '@st/page/element';
import { For, Show, createEffect, createSignal, onCleanup, onSettled } from 'solid-js';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { Annotation, ChangeSet, EditorState, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import type { Extension, Range } from '@codemirror/state';
import { Decoration, EditorView, keymap } from '@codemirror/view';
import type { DecorationSet } from '@codemirror/view';
import { useUi } from '@st/page/context';
import { Name, nameClass } from '@st/page/name';
import type { EntryVersion, TextLink } from '../protocol.ts';
import type { Edited } from './conflict.tsx';
import { localDrafts } from './local-drafts.ts';
import type { CopyOf } from './local-drafts.ts';
import { collapseWhitespace } from './Selection.tsx';
import type { Selected } from './Selection.tsx';

export type Piece = { text: string; link: null } | { text: string; link: string; picture: string | null };

// The text as paragraphs (split at blank lines), each a run of plain pieces and linked names.
export function paragraphsOf(text: string, links: TextLink[]): Piece[][] {
    const sorted = [...links].sort((a, b) => a.from - b.from);
    const paragraphs: Piece[][] = [];
    const breaks = /\n[ \t]*\n\s*/gu;
    let start = 0;
    const cut = (from: number, to: number) => {
        const pieces: Piece[] = [];
        let at = from;
        for (const link of sorted) {
            if (link.to <= from || link.from >= to) continue;
            const linkFrom = Math.max(link.from, from);
            const linkTo = Math.min(link.to, to);
            if (linkFrom > at) pieces.push({ text: text.slice(at, linkFrom), link: null });
            pieces.push({ text: text.slice(linkFrom, linkTo), link: link.entry, picture: link.picture });
            at = linkTo;
        }
        if (at < to) pieces.push({ text: text.slice(at, to), link: null });
        if (pieces.length > 0) paragraphs.push(pieces);
    };
    for (const found of text.matchAll(breaks)) {
        cut(start, found.index);
        start = found.index + found[0].length;
    }
    cut(start, text.length);
    return paragraphs;
}

const linksSet = StateEffect.define<TextLink[]>();

const linkMarks = (links: TextLink[], length: number): DecorationSet => {
    const marks: Range<Decoration>[] = [];
    for (const link of [...links].sort((a, b) => a.from - b.from)) {
        if (link.to > length || link.from >= link.to) continue;
        marks.push(
            Decoration.mark({ class: nameClass({ thing: link.entry, labelKind: 'name' }) }).range(link.from, link.to),
        );
    }
    return Decoration.set(marks, true);
};

// The names stay drawn while the text around them is typed: they move with the edits until the server's links for the
// saved text replace them.
const linked = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(marks, transaction) {
        let next = marks.map(transaction.changes);
        for (const effect of transaction.effects)
            if (effect.is(linksSet)) next = linkMarks(effect.value, transaction.newDoc.length);
        return next;
    },
    provide: (field) => EditorView.decorations.from(field),
});

const gapLine = Decoration.line({ class: 'wb-text-gap' });

const gaps = EditorView.decorations.compute(['doc'], (state) => {
    const builder = new RangeSetBuilder<Decoration>();
    for (let n = 1; n <= state.doc.lines; n++) {
        const line = state.doc.line(n);
        if (line.text.trim() === '' && n > 1 && n < state.doc.lines) builder.add(line.from, line.from, gapLine);
    }
    return builder.finish();
});

const editorTheme: Extension = EditorView.theme({
    '&': { fontSize: 'inherit' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: 'inherit', lineHeight: 'inherit', overflow: 'visible' },
    '.cm-content': { padding: '0', caretColor: 'currentColor' },
    '.cm-line': { padding: '0' },
});

export function EntryText(props: {
    text: string;
    version: EntryVersion;
    copyOf: CopyOf;
    links: TextLink[];
    onSave: (text: string, version: EntryVersion) => Promise<Edited>;
    onEnter: (entry: string, at: HTMLElement) => void;
    onLeave: (event: MouseEvent) => void;
    onOpen: (entry: string) => void;
    onSelect: (selected: Selected) => void;
}) {
    const { focusActions, t } = useUi();
    const [editing, setEditing] = createSignal(false);
    const readSelection = (within: HTMLElement): boolean => {
        const selection = window.getSelection();
        if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false;
        const range = selection.getRangeAt(0);
        if (!within.contains(range.commonAncestorContainer)) return false;
        const keyText = collapseWhitespace(selection.toString());
        if (keyText === '') return false;
        const rect = range.getBoundingClientRect();
        props.onSelect({ keyText, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
        return true;
    };
    return (
        <Show
            when={editing()}
            fallback={
                <div
                    class="wb-text"
                    role="textbox"
                    tabindex={0}
                    aria-label={t('Content')}
                    onMouseUp={(event) => readSelection(event.currentTarget)}
                    onClick={(event) => {
                        const selection = window.getSelection();
                        if (selection && !selection.isCollapsed) return;
                        if (!(event.target as Element).closest('.wb-link')) setEditing(true);
                    }}
                    ref={elementSetup<HTMLDivElement>((element) =>
                        focusActions.attach(element, {
                            when: () => document.activeElement === element,
                            activate: () => void setEditing(true),
                        }),
                    )}
                >
                    <Show when={props.text.trim() !== ''} fallback={<p class="wb-ghost">{t('Content')}</p>}>
                        <For each={paragraphsOf(props.text, props.links)}>
                            {(pieces) => (
                                <p>
                                    <For each={pieces}>
                                        {(piece) =>
                                            piece.link === null ? (
                                                piece.text
                                            ) : (
                                                <a
                                                    class="wb-link"
                                                    href="#"
                                                    onMouseEnter={(event) =>
                                                        props.onEnter(piece.link, event.currentTarget)
                                                    }
                                                    onMouseLeave={(event) => props.onLeave(event)}
                                                    onClick={(event) => {
                                                        event.preventDefault();
                                                        props.onOpen(piece.link);
                                                    }}
                                                >
                                                    <Name
                                                        named={{
                                                            thing: piece.link,
                                                            text: piece.text,
                                                            labelKind: 'name',
                                                        }}
                                                        picture={piece.picture}
                                                    />
                                                </a>
                                            )
                                        }
                                    </For>
                                </p>
                            )}
                        </For>
                    </Show>
                </div>
            }
        >
            <Editor
                text={props.text}
                version={props.version}
                copyOf={props.copyOf}
                links={props.links}
                label={t('Content')}
                onSave={props.onSave}
                onSelect={props.onSelect}
                onDone={() => setEditing(false)}
            />
        </Show>
    );
}

// The change from one text to another as one replacement, from where they first differ to where they last do.
function oneChange(from: string, to: string): { from: number; to: number; insert: string } | null {
    if (from === to) return null;
    let start = 0;
    while (start < from.length && start < to.length && from[start] === to[start]) start++;
    let end = 0;
    while (end < from.length - start && end < to.length - start && from.at(-1 - end) === to.at(-1 - end)) end++;
    return { from: start, to: from.length - end, insert: to.slice(start, to.length - end) };
}

const fromServer = Annotation.define<boolean>();

function Editor(props: {
    text: string;
    version: EntryVersion;
    copyOf: CopyOf;
    links: TextLink[];
    label: string;
    onSave: (text: string, version: EntryVersion) => Promise<Edited>;
    onSelect: (selected: Selected) => void;
    onDone: () => void;
}) {
    const { focusActions } = useUi();
    let host: HTMLDivElement | undefined;
    let view: EditorView | undefined;
    // The text as the server has it at `base.version`, which what is typed is written over. Saves go one at a time:
    // `sent` is the one on its way, `typedSince` what was typed after it.
    let base = { text: props.text, version: props.version };
    let sent: string | null = null;
    let typedSince: ChangeSet | null = null;
    let flight: Promise<void> = Promise.resolve();
    const doc = () => view?.state.doc.toString() ?? '';
    // Takes what the server changed, from `from` to `to`, into the text, past what was typed since `from`.
    const take = (from: string, to: string, past: ChangeSet | null) => {
        const change = oneChange(from, to);
        if (!view || !change) return;
        const changes = ChangeSet.of(change, from.length);
        view.dispatch({ changes: past ? changes.map(past) : changes, annotations: fromServer.of(true) });
    };
    const send = () => {
        if (sent !== null || !view) return;
        const text = doc();
        if (text === base.text) {
            localDrafts.confirm(props.copyOf, text);
            return;
        }
        sent = text;
        typedSince = ChangeSet.empty(text.length);
        flight = (async () => {
            const edited = await props.onSave(text, base.version);
            const theirs =
                edited.done === 'theirs'
                    ? edited.conflict.fields.find((field) => field.field === 'content')?.theirs
                    : undefined;
            const now =
                edited.done === 'theirs'
                    ? { text: typeof theirs === 'string' ? theirs : '', version: edited.conflict.version }
                    : edited.done === 'saved'
                      ? { text: props.text, version: props.version }
                      : null;
            if (now) take(text, now.text, typedSince);
            if (now) base = now;
            sent = null;
            typedSince = null;
            if (edited.done !== 'rejected') send();
        })();
    };
    const settled = async () => {
        let waited: Promise<void> | null = null;
        while (waited !== flight) {
            waited = flight;
            await waited;
        }
    };
    const selected = () => {
        if (!view) return;
        const { from, to, empty } = view.state.selection.main;
        if (empty) return;
        const keyText = collapseWhitespace(view.state.sliceDoc(from, to));
        const start = view.coordsAtPos(from);
        const end = view.coordsAtPos(to, -1);
        if (keyText === '' || !start || !end) return;
        props.onSelect({
            keyText,
            left: Math.min(start.left, end.left),
            right: Math.max(start.right, end.right),
            top: Math.min(start.top, end.top),
            bottom: Math.max(start.bottom, end.bottom),
        });
    };
    onSettled(() => {
        if (!host) return;
        view = new EditorView({
            parent: host,
            state: EditorState.create({
                doc: props.text,
                extensions: [
                    history(),
                    keymap.of([...defaultKeymap, ...historyKeymap]),
                    EditorView.lineWrapping,
                    EditorView.contentAttributes.of({ 'aria-label': props.label }),
                    linked,
                    gaps,
                    editorTheme,
                    EditorView.updateListener.of((update) => {
                        if (!update.docChanged || update.transactions.some((tr) => tr.annotation(fromServer) === true))
                            return;
                        if (typedSince) typedSince = typedSince.compose(update.changes);
                        localDrafts.keep(props.copyOf, { text: doc(), version: base.version });
                        send();
                    }),
                    EditorView.domEventHandlers({
                        blur: () => {
                            void settled().then(() => props.onDone());
                        },
                        mouseup: () => {
                            requestAnimationFrame(selected);
                            return false;
                        },
                        keyup: (event) => {
                            if (event.shiftKey) selected();
                            return false;
                        },
                    }),
                ],
            }),
        });
        view.dispatch({ effects: linksSet.of(props.links) });
        const editor = view;
        const detach = focusActions.attach(editor.dom, { cancel: () => editor.contentDOM.blur() });
        view.focus();
        return detach;
    });
    createEffect(
        () => [props.text, props.version, props.links] as const,
        ([text, version, links]) => {
            if (sent === null && version !== base.version) {
                if (doc() === base.text) {
                    take(base.text, text, null);
                    base = { text, version };
                } else send();
            }
            if (view && doc() === text) view.dispatch({ effects: linksSet.of(links) });
        },
        { defer: true },
    );
    onCleanup(() => view?.destroy());
    return <div class="wb-text wb-text-editing" ref={(element) => (host = element)} />;
}
