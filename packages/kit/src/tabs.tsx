import { For, Show, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Tabs as InteractTabs } from '@pterror/interact-solid/2/tabs';
import { Button } from './button.tsx';
import { held } from './change.ts';
import { placementOf } from './collection.tsx';
import { Deck } from './deck.tsx';
import { createSettle } from './field.tsx';
import { Icon } from './icons.tsx';
import { Popover, anchorOf } from './popover.tsx';
import { TextView, useTextString, useKit } from './text.tsx';
import { component, drawChild } from './view.ts';
import type { MenuAction, TabItem, TabsProps } from './api.ts';

/**
 * Peer views in one place (interact's tabs), each kept drawn once shown, as a `Deck` keeps it, or one `body` under
 * them all. A tab's menu is a popover of buttons against it, as interact has no menu of its own to anchor there; its
 * close control is interact's, which keeps it out of the accessibility tree (Delete closes by keyboard).
 */
export function Tabs(props: TabsProps): JSX.Element {
    const string = useTextString();
    const kit = useKit();
    const iconsOnly = () => kit.iconsOnly?.() === true;
    const control = createSettle();
    const ids = createMemo(() => props.tabs.map((tab) => tab.id));
    const byId = createMemo(() => new Map(props.tabs.map((tab) => [tab.id, tab])));
    const labels = createMemo(() => Object.fromEntries(props.tabs.map((tab) => [tab.id, string(tab.label)])));
    const [menu, setMenu] = createSignal<{ id: string; at: HTMLElement } | null>(null);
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
    // What waits for the press under way to end, while one is: the popover is the browser's light-dismiss one, which
    // the release of the press that opened it would close.
    let pressing: (() => void)[] | null = null;
    const showMenu = (id: string, at: HTMLElement) => {
        if (props.actions === undefined) return;
        if (pressing === null) setMenu({ id, at });
        else pressing.push(() => setMenu({ id, at }));
    };
    const released = () => {
        const waiting = pressing;
        pressing = null;
        if (waiting !== null && waiting.length > 0) setTimeout(() => waiting.forEach((each) => each()));
    };
    window.addEventListener('pointerup', released);
    window.addEventListener('pointercancel', released);
    onCleanup(() => {
        window.removeEventListener('pointerup', released);
        window.removeEventListener('pointercancel', released);
    });
    const listen = (element: HTMLElement) => {
        root = element;
        element.addEventListener('pointerdown', () => (pressing = []), true);
        element.addEventListener('contextmenu', (event) => {
            const at = tabAt(event.target);
            if (at === null || props.actions === undefined) return;
            event.preventDefault();
            showMenu(at.id, at.element);
        });
        element.addEventListener('keydown', (event) => {
            if (!(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) return;
            const at = tabAt(event.target);
            if (at === null || props.actions === undefined) return;
            event.preventDefault();
            showMenu(at.id, at.element);
        });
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

    const opened = createMemo(() => {
        const now = menu();
        return now === null || props.actions === undefined || !byId().has(now.id)
            ? null
            : { ...now, actions: props.actions(now.id) };
    });
    const choose = (action: Extract<MenuAction, { onPress: unknown }>) => {
        setMenu(null);
        return action.onPress();
    };
    const Actions = component((p: { actions: readonly MenuAction[] }) => (
        <div data-part="tab-actions">
            <For each={p.actions}>
                {(action) =>
                    'command' in action ? (
                        <Button command={action.command} />
                    ) : (
                        <Button
                            label={action.label}
                            icon={action.icon}
                            tone={action.tone}
                            disabled={action.disabled}
                            onPress={() => choose(action)}
                        />
                    )
                }
            </For>
        </div>
    ));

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
            <Show when={opened()} keyed>
                {(shown) => (
                    <Popover
                        title={byId().get(shown.id)!.label}
                        anchor={anchorOf(shown.at)}
                        onClose={() => setMenu(null)}
                    >
                        {Actions({ actions: shown.actions })}
                    </Popover>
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
            <Show when={props.iconsOnly}>
                <span data-part="tooltip" aria-hidden="true">
                    <TextView text={props.tab.label} />
                </span>
            </Show>
        </span>
    );
}
