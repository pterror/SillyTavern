import { Show, createContext, createEffect, createSignal, onCleanup, onSettled, useContext } from 'solid-js';
import { ChangeSet, Text } from '@codemirror/state';
import { useUi } from '@st/page/context';
import { elementSetup } from '@st/page/element';
import { inlineName } from '@st/page/name';
import { CountSlot } from '@st/page/text-box';
import type { TextBoxPorts } from '@st/page/text-box';
import type { EntryVersion, TextLink } from '../protocol.ts';
import type { Edited } from './conflict.tsx';
import { localDrafts } from './local-drafts.ts';
import type { CopyOf } from './local-drafts.ts';
import { collapseWhitespace } from './Selection.tsx';
import type { Selected } from './Selection.tsx';

// `from`/`to` are positions in the text.
export type TextRange = { from: number; to: number; class: string; attributes?: Record<string, string> };

// Decorations over a text, drawn by the app's reader/editor. `ranges` returns those within `from`..`to`; `watch` is
// notified when they change.
export type TextOverlay = {
    ranges(from: number, to: number, text: { read(from: number, to: number): string }): readonly TextRange[];
    watch(listener: () => void): () => void;
};

// The app's text reader/editor for a field named `label`, with `overlays` drawn over it.
export type TextPorts = (overlays: TextOverlay[], label: string) => TextBoxPorts;

const TextPortsContext = createContext<TextPorts>();

export const TextPortsProvider = TextPortsContext;

export function useTextPorts(): TextPorts {
    return useContext(TextPortsContext);
}

const LINK_CLASS = 'wb-link';
const LINK_ENTRY = 'data-entry';

// Single replacement spanning the first to the last differing position; null if equal.
function oneChange(from: string, to: string): { from: number; to: number; insert: string } | null {
    if (from === to) return null;
    let start = 0;
    while (start < from.length && start < to.length && from[start] === to[start]) start++;
    let end = 0;
    while (end < from.length - start && end < to.length - start && from.at(-1 - end) === to.at(-1 - end)) end++;
    return { from: start, to: from.length - end, insert: to.slice(start, to.length - end) };
}

// Draws linked names in their entries' name styles. `links` are positions in `linked`; over a newer `drawn` text they
// shift by the change from `linked`, and links the change touches are hidden until links for the current text arrive.
export function linkOverlay() {
    let linked = '';
    let links: TextLink[] = [];
    let drawn = '';
    const listeners = new Set<() => void>();
    const changed = () => {
        for (const listener of [...listeners]) listener();
    };
    const overlay: TextOverlay = {
        ranges(from, to) {
            const change = oneChange(linked, drawn);
            return links.flatMap((link): TextRange[] => {
                let at = { from: link.from, to: link.to };
                if (change && link.to > change.from) {
                    if (link.from < change.to) return [];
                    const by = change.insert.length - (change.to - change.from);
                    at = { from: link.from + by, to: link.to + by };
                }
                if (at.from >= at.to || at.to > drawn.length || at.to <= from || at.from >= to) return [];
                const [box, name] = inlineName(link.entry, link.picture);
                return [
                    {
                        ...at,
                        class: `${box.class} ${LINK_CLASS}`,
                        attributes: { ...box.attributes, [LINK_ENTRY]: link.entry, role: 'link', tabindex: '0' },
                    },
                    { ...at, class: name.class, attributes: name.attributes },
                ];
            });
        },
        watch(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
    return {
        overlay,
        // Links the server found in `text`.
        set(text: string, next: TextLink[]) {
            linked = text;
            links = next;
            changed();
        },
        // The text currently displayed.
        drawing(text: string) {
            if (text === drawn) return;
            drawn = text;
            changed();
        },
    };
}

type Links = ReturnType<typeof linkOverlay>;

// The selection inside `within` and its screen position; null when empty.
function selectedIn(within: HTMLElement): Selected | null {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    if (!within.contains(range.commonAncestorContainer)) return null;
    const keyText = collapseWhitespace(selection.toString());
    if (keyText === '') return null;
    const rect = range.getBoundingClientRect();
    return { keyText, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
}

const linkAt = (target: EventTarget | null): HTMLElement | null =>
    target instanceof Element ? target.closest<HTMLElement>(`.${LINK_CLASS}[${LINK_ENTRY}]`) : null;

function Reader(props: { text: string; ports: TextBoxPorts; class?: string }) {
    const host = (<div class={props.class} />) as HTMLDivElement;
    const reader = props.ports.reader(host);
    createEffect(
        () => props.text,
        (text) => {
            reader.show(text);
        },
    );
    onCleanup(() => reader.stop());
    return host;
}

// Read-only preview of an entry's text, without name links.
export function ReadText(props: { text: string; class: string; label: string }) {
    const ports = useTextPorts()([], props.label);
    return <Reader text={props.text} ports={ports} class={props.class} />;
}

export function EntryText(props: {
    text: string;
    // Token count of `text` and the key of the tokenizer that counted it.
    tokens: number | null;
    tokensKey: string | null;
    version: EntryVersion;
    copyOf: CopyOf;
    links: TextLink[];
    onSave: (text: string, version: EntryVersion) => Promise<Edited>;
    // Shows hover cards for links in `element` until the returned stop; `linkAt` maps a target to its link.
    onHover: (
        element: HTMLElement,
        linkAt: (target: Element) => { entry: string; element: HTMLElement } | null,
    ) => () => void;
    onOpen: (entry: string) => void;
    onSelect: (selected: Selected) => void;
}) {
    const { focusActions, t } = useUi();
    const links = linkOverlay();
    const ports = useTextPorts()([links.overlay], t('Content'));
    // Caret offset where editing starts; null when not editing.
    const [editing, setEditing] = createSignal<number | null>(null);
    const [typed, setTyped] = createSignal<string | null>(null);
    const edit = (event: MouseEvent) => {
        const text = event.currentTarget as HTMLElement;
        const link = linkAt(event.target);
        if (link) {
            event.preventDefault();
            if (event.type === 'click') props.onOpen(link.getAttribute(LINK_ENTRY) ?? '');
            return;
        }
        if (ports.image(event, text)) return;
        const at = ports.editAt(event, text);
        if (at !== null) setEditing(at);
    };
    const linkOf = (target: Element) => {
        const link = linkAt(target);
        return link ? { entry: link.getAttribute(LINK_ENTRY) ?? '', element: link } : null;
    };
    const select = (within: HTMLElement) => {
        const selected = selectedIn(within);
        if (selected) props.onSelect(selected);
    };
    return (
        <>
            <CountSlot
                class="wb-text-count"
                count={ports.count}
                text={() => (editing() !== null ? (typed() ?? props.text) : props.text)}
                counted={() => ({ text: props.text, count: props.tokens, key: props.tokensKey })}
            />
            <Show
                when={editing() !== null}
                fallback={
                    <div
                        class="wb-text"
                        role="textbox"
                        tabindex={0}
                        aria-label={t('Content')}
                        onMouseUp={(event) => {
                            // Double click edits, so don't treat it as a word selection.
                            if (event.detail < 2) select(event.currentTarget);
                        }}
                        onClick={edit}
                        onDblClick={edit}
                        ref={elementSetup<HTMLDivElement>((element) => {
                            const detach = focusActions.attach(element, {
                                when: () => document.activeElement === element,
                                activate: () => void setEditing(0),
                            });
                            const unwatch = props.onHover(element, linkOf);
                            return () => {
                                unwatch();
                                detach();
                            };
                        })}
                    >
                        <Show when={props.text.trim() !== ''} fallback={<p class="wb-ghost">{t('Content')}</p>}>
                            <EntryReader text={props.text} links={props.links} overlay={links} ports={ports} />
                        </Show>
                    </div>
                }
            >
                <Editor
                    text={props.text}
                    version={props.version}
                    copyOf={props.copyOf}
                    links={props.links}
                    overlay={links}
                    ports={ports}
                    at={editing() ?? 0}
                    onSave={props.onSave}
                    onSelect={select}
                    onHover={(element) => props.onHover(element, linkOf)}
                    onShown={setTyped}
                    onDone={() => {
                        setEditing(null);
                        setTyped(null);
                    }}
                />
            </Show>
        </>
    );
}

function EntryReader(props: { text: string; links: TextLink[]; overlay: Links; ports: TextBoxPorts }) {
    createEffect(
        () => [props.text, props.links] as const,
        ([text, links]) => {
            props.overlay.drawing(text);
            props.overlay.set(text, links);
        },
    );
    return <Reader text={props.text} ports={props.ports} />;
}

function Editor(props: {
    text: string;
    version: EntryVersion;
    copyOf: CopyOf;
    links: TextLink[];
    overlay: Links;
    ports: TextBoxPorts;
    at: number;
    onSave: (text: string, version: EntryVersion) => Promise<Edited>;
    onSelect: (within: HTMLElement) => void;
    onHover: (element: HTMLElement) => () => void;
    onShown: (text: string) => void;
    onDone: () => void;
}) {
    let editor: { update(text: string): void; stop(): void } | undefined;
    // `base`: the server's text at `base.version`, which typing applies over. One save in flight at a time: `sent` is
    // in flight, `typedSince` holds edits made after it.
    let base = { text: props.text, version: props.version };
    let sent: string | null = null;
    let typedSince: ChangeSet | null = null;
    let flight: Promise<void> = Promise.resolve();
    // The editor's last reported text; `taking` is true while applying a server change.
    let shown = '';
    let taking = false;
    const show = (text: string) => {
        shown = text;
        props.overlay.drawing(text);
        props.onShown(text);
    };
    // Applies the server's change from `from` to `to`, rebased past `past` (edits typed since `from`).
    const take = (from: string, to: string, past: ChangeSet | null) => {
        const change = oneChange(from, to);
        if (!editor || !change) return;
        const changes = ChangeSet.of(change, from.length);
        const next = (past ? changes.map(past) : changes).apply(Text.of(shown.split('\n'))).toString();
        taking = true;
        try {
            editor.update(next);
        } finally {
            taking = false;
        }
        show(next);
    };
    const send = () => {
        if (sent !== null || !editor) return;
        const text = shown;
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
    const done = () => void settled().then(() => props.onDone());
    const typed = (text: string) => {
        if (taking) return;
        const change = oneChange(shown, text);
        if (typedSince && change) typedSince = typedSince.compose(ChangeSet.of(change, shown.length));
        show(text);
        localDrafts.keep(props.copyOf, { text, version: base.version });
        send();
    };
    let host: HTMLDivElement | undefined;
    onSettled(() => {
        if (!host) return;
        props.overlay.set(props.text, props.links);
        show(props.text);
        editor = props.ports.editor(host, props.text, props.at, typed, done);
        const unwatch = props.onHover(host);
        return () => {
            unwatch();
            editor?.stop();
        };
    });
    createEffect(
        () => [props.text, props.version, props.links] as const,
        ([text, version, links]) => {
            if (sent === null && version !== base.version) {
                if (shown === base.text) {
                    take(base.text, text, null);
                    base = { text, version };
                } else send();
            }
            if (shown === text) props.overlay.set(text, links);
        },
        { defer: true },
    );
    return (
        <div
            class="wb-text"
            ref={(element) => (host = element)}
            onFocusOut={(event) => {
                if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) done();
            }}
            onMouseUp={(event) => {
                const within = event.currentTarget;
                requestAnimationFrame(() => props.onSelect(within));
            }}
            onKeyUp={(event) => {
                if (event.shiftKey) props.onSelect(event.currentTarget);
            }}
        />
    );
}

// Read in the app's reader, edited in place in its editor: blur commits, Escape cancels. `tokens`: token count of
// `value`; `tokensKey`: the tokenizer that counted it.
export function EditableText(props: {
    value: string;
    tokens: number | null;
    tokensKey: string | null;
    label: string;
    placeholder: string;
    class: string;
    onSave: (value: string) => void;
}) {
    const { focusActions } = useUi();
    const ports = useTextPorts()([], props.label);
    const [editing, setEditing] = createSignal<number | null>(null);
    const [typed, setTyped] = createSignal<string | null>(null);
    const edit = (event: MouseEvent) => {
        const text = event.currentTarget as HTMLElement;
        if (ports.image(event, text)) return;
        const at = ports.editAt(event, text);
        if (at !== null) setEditing(at);
    };
    return (
        <>
            <CountSlot
                class="wb-text-count"
                count={ports.count}
                text={() => (editing() !== null ? (typed() ?? props.value) : props.value)}
                counted={() => ({ text: props.value, count: props.tokens, key: props.tokensKey })}
            />
            <Show
                when={editing() !== null}
                fallback={
                    <div
                        class={props.class}
                        role="textbox"
                        tabindex={0}
                        aria-label={props.label}
                        onClick={edit}
                        onDblClick={edit}
                        ref={elementSetup<HTMLDivElement>((element) =>
                            focusActions.attach(element, {
                                when: () => document.activeElement === element,
                                activate: () => void setEditing(0),
                            }),
                        )}
                    >
                        <Show
                            when={props.value.trim() !== ''}
                            fallback={<span class="wb-ghost">{props.placeholder}</span>}
                        >
                            <Reader text={props.value} ports={ports} />
                        </Show>
                    </div>
                }
            >
                <TextEditing
                    value={props.value}
                    class={props.class}
                    ports={ports}
                    at={editing() ?? 0}
                    onTyped={setTyped}
                    onDone={(value) => {
                        setEditing(null);
                        setTyped(null);
                        if (value !== null && value !== props.value) props.onSave(value);
                    }}
                />
            </Show>
        </>
    );
}

// `onDone`: the typed text, or null when cancelled.
function TextEditing(props: {
    value: string;
    class: string;
    ports: TextBoxPorts;
    at: number;
    onTyped: (value: string) => void;
    onDone: (value: string | null) => void;
}) {
    let typed: string | null = null;
    let finished = false;
    const finish = (keep: boolean) => {
        if (finished) return;
        finished = true;
        props.onDone(keep ? (typed ?? props.value) : null);
    };
    return (
        <div
            class={props.class}
            ref={elementSetup<HTMLDivElement>((host) => {
                const editor = props.ports.editor(
                    host,
                    props.value,
                    props.at,
                    (text) => {
                        typed = text;
                        props.onTyped(text);
                    },
                    () => finish(false),
                );
                return () => editor.stop();
            })}
            onFocusOut={(event) => {
                if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
                    finish(true);
            }}
        />
    );
}
