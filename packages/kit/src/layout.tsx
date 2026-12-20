import { Show, createContext, createMemo, createUniqueId, untrack, useContext } from 'solid-js';
import { Dynamic } from '@solidjs/web';
import type { JSX } from '@solidjs/web';
import { createDisclosure } from '@pterror/interact-solid/2/disclosure';
import type { Headless } from '@pterror/interact-solid/ready';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { Button } from './button.tsx';
import { createSettle } from './field.tsx';
import { TextView } from './text.tsx';
import { drawChild } from './view.ts';
import type { Child } from './view.ts';

// Layout takes no spacing, sizes or alignment: every gap comes from the tokens by the container's role, and narrow
// containers rearrange by container queries in style.css.

const LevelContext = createContext(0);

const heading = (level: number) => `h${Math.min(6, Math.max(1, level))}`;

/** Children in a column. */
export const Stack = (props: { children?: Child }): JSX.Element => (
    <div data-kit="stack">{drawChild(props.children)}</div>
);

/** Children in a line that wraps. */
export const Row = (props: { children?: Child }): JSX.Element => <div data-kit="row">{drawChild(props.children)}</div>;

/** In a Row: these children, and what follows, go to the end edge. */
export const Push = (props: { children?: Child }): JSX.Element => (
    <div data-kit="push">{drawChild(props.children)}</div>
);

/** Items in as many equal columns as fit; an item's least width is a token by its kind. */
export const Grid = (props: { of?: 'card' | 'thumbnail' | undefined; children?: Child }): JSX.Element => (
    <div data-kit="grid" data-of={props.of ?? 'card'}>
        {drawChild(props.children)}
    </div>
);

/** A region that scrolls; the browser's scroll anchoring keeps what is in view in place as content changes above it. */
export const Scroll = (props: { children?: Child }): JSX.Element => (
    <div data-kit="scroll">{drawChild(props.children)}</div>
);

/**
 * A list pane and a detail pane side by side; in a narrow container one at a time: the detail while there is one,
 * with a back action that calls `onBack`.
 */
export const Split = (props: { list: Child; detail?: Child; onBack?: (() => void) | undefined }): JSX.Element => {
    const showing = () =>
        props.detail === undefined || props.detail === null || props.detail === false ? 'list' : 'detail';
    return (
        <div data-kit="split" data-showing={showing()}>
            <div data-part="list">{drawChild(props.list)}</div>
            <div data-part="detail">
                <Show when={props.onBack}>
                    {(back) => (
                        <span data-part="back">
                            <Button label={text`Back`} icon="back" onPress={back()} />
                        </span>
                    )}
                </Show>
                {drawChild(props.detail)}
            </div>
        </div>
    );
};

/** One page: its heading is level 1, and sections inside count down from it. */
export function Page(props: { title: Text; actions?: Child; status?: Child; children?: Child }): JSX.Element {
    return (
        <section data-kit="page">
            <header data-part="header">
                <h1 data-part="title">
                    <TextView text={props.title} />
                </h1>
                <Show when={props.actions}>
                    <div data-part="actions">{drawChild(props.actions)}</div>
                </Show>
            </header>
            <Show when={props.status}>
                <div data-part="status">{drawChild(props.status)}</div>
            </Show>
            <div data-part="body">
                <LevelContext value={1}>{drawChild(props.children)}</LevelContext>
            </div>
        </section>
    );
}

type Part = Parameters<Headless['propsOf']>[0];

const partsIn = (part: Part): readonly Part[] =>
    (part.content as readonly ({ part: Part } | object)[]).flatMap((child) => ('part' in child ? [child.part] : []));

/**
 * A titled part of a page or dialog; its heading level follows its nesting. `collapsible` makes its heading a
 * disclosure button (open as `open` says, else its own state, open at first).
 */
export function Section(props: {
    title: Text;
    collapsible?: boolean | undefined;
    open?: boolean | undefined;
    onOpenChange?: ((open: boolean) => void) | undefined;
    children?: Child;
}): JSX.Element {
    const level = useContext(LevelContext) + 1;
    const tag = heading(level);
    const body = () => <LevelContext value={level}>{drawChild(props.children)}</LevelContext>;
    if (untrack(() => props.collapsible) !== true)
        return (
            <section data-kit="section">
                <Dynamic component={tag} data-part="title">
                    <TextView text={props.title} />
                </Dynamic>
                <div data-part="body">{body()}</div>
            </section>
        );
    const disclosure = createDisclosure({
        id: `section-${createUniqueId().replaceAll(/[^\w-]/g, '')}`,
        get open() {
            return props.open;
        },
        defaultOpen: true,
        label: null,
        onOpenChange: (open: boolean) => props.onOpenChange?.(open),
    } as Parameters<typeof createDisclosure>[0]);
    const root = untrack(() => disclosure.view().root);
    const [trigger, panel] = partsIn(root);
    const open = createMemo(() => partsIn(disclosure.view().root)[1]?.hidden === false);
    return (
        <section data-kit="section" data-collapsible="" data-open={open() ? '' : undefined}>
            <div {...disclosure.propsOf(root)}>
                <Dynamic component={tag} data-part="title">
                    <button {...disclosure.propsOf(trigger!)} type="button">
                        <TextView text={props.title} />
                    </button>
                </Dynamic>
                <div {...disclosure.propsOf(panel!)} data-part="body">
                    {body()}
                </div>
            </div>
            <span {...disclosure.liveRegion} />
        </section>
    );
}

/**
 * Fields submitted together, where values aren't saved as typed (dialogs): Enter in a one-line field submits, the
 * submit button shows the submission running and failing, and an invalid field stops it and takes focus.
 */
export function Form(props: {
    submitLabel: Text;
    onSubmit: () => PromiseLike<unknown> | void;
    actions?: Child;
    children?: Child;
}): JSX.Element {
    const state = createSettle();
    let form: HTMLFormElement | undefined;
    const submit = () => {
        if (state.busy()) return;
        const invalid = form?.querySelector<HTMLElement>('[aria-invalid=true]');
        if (invalid !== null && invalid !== undefined) {
            invalid.focus();
            return;
        }
        const until = props.onSubmit();
        if (until !== undefined) state.settle(until);
    };
    return (
        <form
            data-kit="form"
            ref={(element) => {
                form = element;
                // Capturing, since the field's own handling may stop Enter; the submission waits for the field to
                // commit what was typed.
                element.addEventListener(
                    'keydown',
                    (event) => {
                        const target = event.target as HTMLElement;
                        if (event.key !== 'Enter' || target.tagName !== 'INPUT' || event.isComposing) return;
                        queueMicrotask(submit);
                    },
                    true,
                );
            }}
            onSubmit={(event) => event.preventDefault()}
        >
            <div data-part="body">{drawChild(props.children)}</div>
            <div data-part="actions">
                {drawChild(props.actions)}
                <span data-part="submit">
                    <Button label={props.submitLabel} tone="primary" state={state} onPress={submit} />
                </span>
            </div>
        </form>
    );
}
