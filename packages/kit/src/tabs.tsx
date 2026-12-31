import { Show, createEffect, createMemo, onCleanup, untrack } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Tabs as InteractTabs } from '@pterror/interact-solid/2/tabs';
import { held } from './change.ts';
import { placementOf } from './collection.tsx';
import { Deck } from './deck.tsx';
import { createSettle } from './field.tsx';
import { Icon } from './icons.tsx';
import { TextView, useTextString, useKit } from './text.tsx';
import { CUT, showTips } from './tooltip.ts';
import { drawChild } from './view.ts';
import type { TabItem, TabsProps } from './api.ts';

/**
 * Peer views in one place (interact's tabs), each kept drawn once shown, as a `Deck` keeps it, or one `body` under
 * them all. A tab's
 * close control is interact's, which keeps it out of the accessibility tree (Delete closes by keyboard).
 */
export function Tabs(props: TabsProps): JSX.Element {
    const string = useTextString();
    const kit = useKit();
    const iconsOnly = () => kit.iconsOnly?.() === true;
    const control = createSettle();
    showTips();
    const ids = createMemo(() => props.tabs.map((tab) => tab.id));
    const byId = createMemo(() => new Map(props.tabs.map((tab) => [tab.id, tab])));
    const labels = createMemo(() => Object.fromEntries(props.tabs.map((tab) => [tab.id, string(tab.label)])));
    let root: HTMLElement | undefined;

    const run = (until: PromiseLike<unknown> | void) => {
        if (until !== undefined) control.settle(until);
    };
    // A tab of these tabs (not of tabs drawn in the body) at `target`, and its id.
    const tabAt = (target: EventTarget | null) => {
        const tab = target instanceof Element ? target.closest('[role=tab]') : null;
        if (tab === null || tab.closest('[data-kit=tabs]') !== root) return null;
        const id = tab.querySelector('[data-part=tab-label]')?.getAttribute('data-item');
        return id === null || id === undefined ? null : { id, element: tab as HTMLElement };
    };
    const listen = (element: HTMLElement) => {
        root = element;
        element.addEventListener('contextmenu', (event) => {
            const at = tabAt(event.target);
            if (at === null || props.onMenu === undefined) return;
            event.preventDefault();
            const { clientX, clientY } = event;
            props.onMenu(at.id, { getBoundingClientRect: () => new DOMRect(clientX, clientY, 0, 0) });
        });
        element.addEventListener('keydown', (event) => {
            if (!(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) return;
            const at = tabAt(event.target);
            if (at === null || props.onMenu === undefined) return;
            event.preventDefault();
            props.onMenu(at.id, at.element);
        });
        element.addEventListener(
            'wheel',
            (event) => {
                const list = event.target instanceof Element ? event.target.closest('[role=tablist]') : null;
                if (list === null || list.parentElement?.parentElement !== root) return;
                if (event.ctrlKey || event.deltaX !== 0 || list.scrollWidth <= list.clientWidth) return;
                event.preventDefault();
                const unit = [1, 16, list.clientWidth][event.deltaMode] ?? 1;
                list.scrollLeft += event.deltaY * unit * (getComputedStyle(list).direction === 'rtl' ? -1 : 1);
            },
            { passive: false },
        );
        element.addEventListener('dblclick', (event) => {
            const at = tabAt(event.target);
            if (at !== null) props.onKeep?.(at.id);
        });
        element.addEventListener('auxclick', (event) => {
            const at = tabAt(event.target);
            if (event.button !== 1 || at === null || props.onClose === undefined) return;
            event.preventDefault();
            run(props.onClose(at.id));
        });
    };

    // Keeps the selected tab in sight: when another is selected, tabs come or go, or the row's width changes.
    const reveal = () => {
        const list = root?.querySelector(':scope > [data-part=tabs] > [role=tablist]');
        const tab = list?.querySelector(':scope > [role=tab][aria-selected=true]');
        if (!list || !tab) return;
        const row = list.getBoundingClientRect();
        const at = tab.getBoundingClientRect();
        if (at.left < row.left || at.width > row.width) list.scrollLeft += at.left - row.left;
        else if (at.right > row.right) list.scrollLeft += at.right - row.right;
    };
    const resized = new ResizeObserver(reveal);
    onCleanup(() => resized.disconnect());
    createEffect(
        () => [props.selected, ids()] as const,
        () => {
            // Observing reports once after the next layout, by when the tabs are drawn.
            const list = root?.querySelector(':scope > [data-part=tabs] > [role=tablist]');
            if (!list) return;
            resized.unobserve(list);
            resized.observe(list);
        },
    );

    // Drawn once: interact reads its slot again whenever the panel's content changes, and what is drawn again takes
    // the app's element (`body`) or the views kept (`panel`) from what was drawn before.
    const content = untrack(() =>
        props.body === undefined ? (
            <Deck
                {...{
                    get shown() {
                        return props.selected;
                    },
                    get views() {
                        return ids();
                    },
                    view: (id: string) => props.panel?.(id),
                }}
            />
        ) : (
            <div data-part="body">{drawChild(props.body)}</div>
        ),
    );
    return (
        <div
            data-kit="tabs"
            data-icons-only={iconsOnly() ? '' : undefined}
            data-focused={props.focused === true ? '' : undefined}
            data-body={props.body === undefined ? undefined : ''}
            ref={listen}
        >
            <InteractTabs
                {...{
                    get items() {
                        return ids();
                    },
                    get itemLabels() {
                        return labels();
                    },
                    get value() {
                        return props.selected;
                    },
                    get label() {
                        return string(props.label);
                    },
                    get manual() {
                        return props.manual === true;
                    },
                    get removable() {
                        return props.onClose !== undefined;
                    },
                    get reorderable() {
                        return props.onReorder !== undefined;
                    },
                    closeContent: true,
                    item: (id: string | number, collection: string) =>
                        collection === 'closes' ? (
                            <Icon name="close" />
                        ) : (
                            <Show when={byId().get(String(id))}>
                                {(tab) => <TabLabel id={String(id)} tab={tab()} iconsOnly={iconsOnly()} />}
                            </Show>
                        ),
                    onValueChange: (next: string | number | null) => {
                        if (next !== null && String(next) !== props.selected) props.onSelect(String(next));
                    },
                    onRemove: (effect: { item: string | number }) => {
                        if (props.onClose !== undefined) run(props.onClose(String(effect.item)));
                    },
                    onItemsChange: held(control, (next: readonly (string | number)[]) => {
                        const moved = placementOf(ids(), next.map(String));
                        if (moved === null || props.onReorder === undefined) return undefined;
                        return props.onReorder(moved.id, moved.placement);
                    }),
                }}
            >
                {content}
            </InteractTabs>
            <Show when={props.end !== undefined}>
                <div data-part="end">{drawChild(props.end)}</div>
            </Show>
            <Show when={control.failure()}>
                {(why) => (
                    <p data-part="note" role="alert">
                        <TextView text={why()} />
                    </p>
                )}
            </Show>
        </div>
    );
}

// A tab's content; `data-item`: its id, its identity for tests.
function TabLabel(props: { id: string; tab: TabItem; iconsOnly: boolean }): JSX.Element {
    return (
        <span
            data-part="tab-label"
            data-item={props.id}
            data-tip={props.iconsOnly ? '' : CUT}
            data-tentative={props.tab.tentative === true ? '' : undefined}
            data-empty={props.tab.empty === true ? '' : undefined}
            data-pinned={props.tab.pinned === true ? '' : undefined}
            // A picture's own drag would cancel the tab's.
            onDragStart={(event) => event.preventDefault()}
        >
            <Show
                when={props.tab.picture}
                fallback={<Show when={props.tab.icon}>{(name) => <Icon name={name()} />}</Show>}
            >
                {(picture) => (
                    <span data-part="picture" aria-hidden="true">
                        {drawChild(picture())}
                    </span>
                )}
            </Show>
            <span data-part="title">
                <TextView text={props.tab.label} />
            </span>
            <Show when={props.tab.pinned === true}>
                <span data-part="pinned">
                    <Icon name="pin" />
                </span>
            </Show>
        </span>
    );
}
