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

/** Text being edited, with its Cancel and Done, whose room is kept while it isn't: their own, or in the text's row. */
export function Edit(props: EditProps): JSX.Element {
    const kit = useKit();
    const states = { cancel: createSettle(), done: createSettle() };
    // Whether there is one doesn't change: an Edit is drawn with a row or without.
    const hasRow = 'row' in props;
    let root!: HTMLDivElement;
    let actions!: HTMLElement;
    // Whether focus came in and hasn't gone elsewhere in the page since.
    let isIn = false;
    let isPressed = false;

    const holds = (part: HTMLElement, target: EventTarget | null) => target instanceof Node && part.contains(target);
    const isOverPage = (target: Element) => {
        const layer = target.closest(LAYER);
        return layer !== null && !layer.contains(root);
    };
    const leave = () => {
        isIn = false;
        if (untrack(() => props.of.isOpen())) props.of.left(pressOver());
    };
    // Settles after the click that the press makes, if any.
    const pressOver = () =>
        new Promise<void>((resolve) => {
            if (!isPressed) {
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
        const came = (event: FocusEvent) => {
            // What took focus may be gone by now, focus with it on what stands in its place (a button come into
            // reach, reach.ts): that one's own event tells where focus is.
            if (event.target instanceof Node && !event.target.isConnected) return;
            // While the text is read, the controls of its row are no part of an edit: focus there isn't in one that
            // begins meanwhile.
            if (holds(root, event.target)) isIn = !hasRow || props.of.isOpen();
            else if (isIn && event.target instanceof Element && !isOverPage(event.target)) leave();
        };
        // A press on nothing that takes focus only takes it away. Focus gone to another window comes back.
        const went = () => {
            setTimeout(() => {
                const focused = document.activeElement;
                const isNowhere = focused === null || focused === document.body;
                if (isIn && root.isConnected && isNowhere && document.hasFocus()) leave();
            });
        };
        const pressed = (event: PointerEvent) => {
            isPressed = event.type === 'pointerdown';
        };
        const presses = ['pointerdown', 'pointerup', 'pointercancel'] as const;
        for (const type of presses) document.addEventListener(type, pressed, { capture: true });
        document.addEventListener('focusin', came);
        document.addEventListener('focusout', went);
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
            for (const type of presses) document.removeEventListener(type, pressed, { capture: true });
            document.removeEventListener('focusin', came);
            document.removeEventListener('focusout', went);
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
        (isOpen) => {
            // The next edit starts without what went wrong in this one.
            if (!isOpen) for (const state of [states.cancel, states.done]) state.settle(Promise.resolve());
            const focused = document.activeElement;
            if (isOpen || !holds(root, focused)) return;
            isIn = false;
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
                    <span data-part="end" inert={props.of.isOpen()}>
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
