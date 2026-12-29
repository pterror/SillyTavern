import { Show, createEffect, onSettled, untrack } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { text } from '@st/protocol/text';
import { Button } from './button.tsx';
import { createSettle } from './field.tsx';
import { useKit } from './text.tsx';
import type { EditKeys } from './text.tsx';
import { drawChild } from './view.ts';
import type { EditProps } from './api.ts';

// What opens over a page: a menu, a list of suggestions, the formatting bar, a dialog.
const LAYER = '[popover], dialog, [role=dialog], [role=menu], [role=listbox]';

function plainKeys(element: HTMLElement, { confirm, cancel }: EditKeys): () => void {
    const pressed = (event: KeyboardEvent) => {
        if (event.defaultPrevented || event.isComposing) return;
        const run = { Enter: confirm, Escape: cancel }[event.key];
        if (run !== undefined && run(event) !== false) event.preventDefault();
    };
    element.addEventListener('keydown', pressed);
    return () => element.removeEventListener('keydown', pressed);
}

/** Where the caret is drawn; null for one in a single-line field, or for none. */
function caretBox(within: HTMLElement): DOMRect | null {
    const selection = document.getSelection();
    const node = selection?.focusNode ?? null;
    if (selection === null || node === null || !within.contains(node)) return null;
    const range = document.createRange();
    range.setStart(node, selection.focusOffset);
    const box = range.getBoundingClientRect();
    if (box.height > 0) return box;
    // On an empty line a range has no box.
    return (node instanceof Element ? node : node.parentElement)?.getBoundingClientRect() ?? null;
}

function scrollerOf(element: HTMLElement): HTMLElement | null {
    for (let at = element.parentElement; at !== null; at = at.parentElement)
        if (at.scrollHeight > at.clientHeight && /auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
    return null;
}

/** An edit as the page's focus and presses concern it. `isIn`: whether focus came in and hasn't gone elsewhere since. */
type Watched = {
    readonly root: HTMLElement;
    isIn: boolean;
    /** Focus came to something in `root`: whether that is in the edit. */
    readonly came: () => boolean;
    /** Focus that was in went elsewhere in the page. */
    readonly left: () => void;
    readonly isOverPage: (target: Element) => boolean;
};

/**
 * Where focus is and whether a pointer is down, heard once for all the edits of a document and told to those it
 * concerns: the ones focus is in or was in. A list draws an edit for each of thousands of messages, and a listener
 * of each would make every press and every move of focus cost as many calls.
 */
function watchOf(document: Document) {
    const known = watches.get(document);
    if (known) return known;
    const byRoot = new Map<Node, Watched>();
    const inside = new Set<Watched>();
    let isPressed = false;
    const set = (watched: Watched, isIn: boolean) => {
        watched.isIn = isIn;
        if (isIn) inside.add(watched);
        else inside.delete(watched);
    };
    const came = (event: FocusEvent) => {
        const { target } = event;
        const holding = new Set<Watched>();
        for (let at = target instanceof Node ? target : null; at !== null; at = at.parentNode) {
            const watched = byRoot.get(at);
            if (watched !== undefined) holding.add(watched);
        }
        // While the text is read, the controls of its row are no part of an edit: focus there isn't in one that
        // begins meanwhile.
        for (const watched of holding) set(watched, watched.came());
        for (const watched of [...inside]) {
            if (holding.has(watched) || !(target instanceof Element) || watched.isOverPage(target)) continue;
            set(watched, false);
            watched.left();
        }
    };
    // A press on nothing that takes focus only takes it away. Focus gone to another window comes back.
    const went = () => {
        if (inside.size === 0) return;
        setTimeout(() => {
            const focused = document.activeElement;
            if (!(focused === null || focused === document.body) || !document.hasFocus()) return;
            for (const watched of [...inside]) {
                if (!watched.root.isConnected) continue;
                set(watched, false);
                watched.left();
            }
        });
    };
    const pressed = (event: PointerEvent) => {
        isPressed = event.type === 'pointerdown';
    };
    for (const type of ['pointerdown', 'pointerup', 'pointercancel'] as const)
        document.addEventListener(type, pressed, { capture: true });
    document.addEventListener('focusin', came);
    document.addEventListener('focusout', went);
    const watch = {
        isPressed: () => isPressed,
        /** Hears for an edit from here on. `out`: focus is no longer in it; `remove`: it is gone. */
        add(watched: Watched): { out: () => void; remove: () => void } {
            byRoot.set(watched.root, watched);
            return {
                out: () => set(watched, false),
                remove: () => {
                    byRoot.delete(watched.root);
                    inside.delete(watched);
                },
            };
        },
    };
    watches.set(document, watch);
    return watch;
}
const watches = new WeakMap<
    Document,
    { isPressed: () => boolean; add: (watched: Watched) => { out: () => void; remove: () => void } }
>();

/** Text being edited, with its Cancel and Done, whose room is kept while it isn't: their own, or in the text's row. */
export function Edit(props: EditProps): JSX.Element {
    const kit = useKit();
    const states = { cancel: createSettle(), done: createSettle() };
    // Whether there is one doesn't change: an Edit is drawn with a row or without.
    const hasRow = 'row' in props;
    let root!: HTMLDivElement;
    let actions!: HTMLElement;
    const watch = watchOf(document);
    let watched: { out: () => void; remove: () => void } | null = null;

    const holds = (part: HTMLElement, target: EventTarget | null) => target instanceof Node && part.contains(target);
    const isOverPage = (target: Element) => {
        const layer = target.closest(LAYER);
        return layer !== null && !layer.contains(root);
    };
    const left = () => {
        if (untrack(() => props.of.isOpen())) props.of.left(pressOver());
    };
    // Settles after the click that the press makes, if any.
    const pressOver = () =>
        new Promise<void>((resolve) => {
            if (!watch.isPressed()) {
                resolve();
                return;
            }
            const over = new AbortController();
            const released = () => {
                over.abort();
                setTimeout(resolve);
            };
            for (const type of ['pointerup', 'pointercancel'])
                document.addEventListener(type, released, { signal: over.signal });
        });
    // Brings what still has to be answered into view, which comes under the text.
    const showRest = () => {
        requestAnimationFrame(() => {
            const scroller = scrollerOf(root);
            if (scroller === null || !untrack(() => props.of.isOpen())) return;
            const below = root.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom;
            if (below > 0) scroller.scrollBy(0, below);
        });
    };
    const end = (how: 'cancel' | 'done', byKey: boolean) => {
        const until = props.of[how]({ byKey });
        if (how === 'done') until?.then(showRest, showRest);
        return until;
    };
    const endByKey = (how: 'cancel' | 'done') => {
        if (states[how].busy()) return;
        const until = end(how, true);
        if (until !== undefined) states[how].settle(until);
    };

    onSettled(() => {
        watched = watch.add({
            root,
            isIn: false,
            came: () => !hasRow || untrack(() => props.of.isOpen()),
            left,
            isOverPage,
        });
        const keys: EditKeys = {
            confirm(event) {
                const { ctrlKey, metaKey } = event as KeyboardEvent;
                const isPlain = !ctrlKey && !metaKey;
                // Enter on a button presses it.
                if (!props.of.isOpen() || (isPlain && (props.line !== true || holds(actions, event.target))))
                    return false;
                endByKey('done');
            },
            cancel() {
                if (!props.of.isOpen()) return false;
                endByKey('cancel');
            },
        };
        const unbind = kit.editKeys?.(root, keys);
        // A dialog takes Escape as it bubbles, before the user's keys, which the window hears.
        const isInDialog = root.closest('[data-kit="dialog"]') !== null;
        const unbindPlain = unbind === undefined || isInDialog ? plainKeys(root, keys) : undefined;
        return () => {
            watched?.remove();
            unbind?.();
            unbindPlain?.();
        };
    });
    // At the bottom of the view, the buttons would cover the line being typed.
    const uncover = () => {
        requestAnimationFrame(() => {
            const buttons = actions.getBoundingClientRect();
            const caret = caretBox(root);
            const covered = caret === null ? 0 : caret.bottom - buttons.top;
            if (covered > 0 && caret!.top < buttons.bottom) scrollerOf(root)?.scrollBy(0, covered);
        });
    };
    // Focus left in the text would leave its keys there, with the edit over.
    createEffect(
        () => props.of.isOpen(),
        (isOpen, wasOpen) => {
            // The next edit starts without what went wrong in this one.
            if (!isOpen) for (const state of [states.cancel, states.done]) state.settle(Promise.resolve());
            // Only as an edit ends: what it is an edit of may change while it is read, with focus on a control of its row.
            if (isOpen || wasOpen !== true) return;
            const focused = document.activeElement;
            if (!holds(root, focused)) return;
            watched?.out();
            (focused as HTMLElement).blur();
        },
    );

    const cancel = (iconOnly: boolean) => (
        <Button
            label={text`Cancel`}
            icon="close"
            iconOnly={iconOnly}
            state={states.cancel}
            onPress={() => end('cancel', false)}
        />
    );
    const done = (iconOnly: boolean) => (
        <Button
            label={text`Done`}
            icon="check"
            tone="primary"
            iconOnly={iconOnly}
            state={states.done}
            onPress={() => end('done', false)}
        />
    );
    return (
        <div
            ref={root}
            data-kit="edit"
            data-line={props.line === true ? '' : undefined}
            data-row={hasRow ? '' : undefined}
            data-open={props.of.isOpen() ? '' : undefined}
            data-end-stays={props.rowEndStays === true ? '' : undefined}
        >
            <div data-part="text" onFocusIn={() => props.of.begin()} onInput={uncover}>
                {drawChild(props.children)}
            </div>
            {hasRow ? (
                <div ref={(element: HTMLElement) => (actions = element)} data-part="row">
                    <Show when={props.of.isOpen()} fallback={drawChild(props.row)}>
                        {/* Done first: where the control that began the edit was. */}
                        <span data-part="editing">
                            {done(true)}
                            {cancel(true)}
                            {drawChild(props.rowMore)}
                        </span>
                    </Show>
                    <span data-part="end" inert={props.of.isOpen() && props.rowEndStays !== true}>
                        {drawChild(props.rowEnd)}
                    </span>
                </div>
            ) : (
                <span ref={(element: HTMLElement) => (actions = element)} data-part="actions">
                    {cancel(false)}
                    {done(false)}
                </span>
            )}
        </div>
    );
}
