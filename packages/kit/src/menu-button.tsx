import { Show, createMemo, createSignal, untrack } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { MenuButton as InteractMenuButton } from '@pterror/interact-solid/2/menu-button';
import type { Text } from '@st/protocol/text';
import { Standalone, createSettle } from './field.tsx';
import { Icon } from './icons.tsx';
import { STATUS_STYLE, useReach } from './reach.ts';
import { TextView, useKit, useTextString } from './text.tsx';
import { showTips } from './tooltip.ts';
import type { IconName, MenuButtonProps, Tone } from './api.ts';

export type { MenuAction, MenuButtonProps } from './api.ts';

type Entry = {
    readonly id: string;
    readonly label: Text | undefined;
    readonly icon: IconName | undefined;
    readonly tone: Tone;
    readonly command: string | undefined;
    readonly disabled: boolean;
    readonly run: () => PromiseLike<unknown> | void;
};

const NONE: readonly Entry[] = [];

/**
 * A button opening a menu of actions or registered commands (interact's menu button): Enter, Space or Down opens it on
 * its first item, Up on its last; a chosen item runs and the menu closes, focus back on the button.
 *
 * Its items are made while it is in reach: under the pointer, holding focus, or open. Out of reach its menu is empty,
 * since nothing reads a closed menu and each item costs as much as a button: a list gives every row one.
 */
export function MenuButton(props: MenuButtonProps): JSX.Element {
    const kit = useKit();
    const string = useTextString();
    const control = createSettle();
    const isRowInReach = useReach();
    // Ids are positions: an item has no identity of its own, and the menu never changes the items.
    const entries = createMemo((): readonly Entry[] =>
        props.items.map((item, at): Entry => {
            const id = String(at);
            if ('command' in item) {
                const command = kit.command(item.command);
                return {
                    id,
                    label: command?.label,
                    icon: command?.icon,
                    tone: 'normal',
                    command: item.command,
                    disabled: command === undefined,
                    run: () => command?.run(),
                };
            }
            return {
                id,
                label: item.label,
                icon: item.icon,
                tone: item.tone ?? 'normal',
                command: undefined,
                disabled: item.disabled === true,
                run: item.onPress,
            };
        }),
    );
    const [isInReach, setInReach] = createSignal(false);
    let root!: HTMLElement;
    const reached = () => {
        if (!untrack(isInReach)) setInReach(true);
    };
    // Once what took the pointer or focus away has settled: focus moves into the menu as it opens.
    const left = () => {
        setTimeout(() => {
            const isHeld =
                root.matches(':hover') ||
                root.contains(document.activeElement) ||
                root.querySelector('[aria-expanded="true"]') !== null;
            if (!isHeld) setInReach(false);
        });
    };
    const shown = (): readonly Entry[] => (isInReach() ? entries() : NONE);
    const entryOf = (id: string | number) => entries()[Number(id)];
    const choose = (effect: { item: string | number }) => {
        const entry = entryOf(effect.item);
        if (entry === undefined || entry.disabled || control.busy()) return;
        // Run once the press that chose it is over: a dialog the item opens would take that press's release for a
        // press outside it, and close.
        setTimeout(() => {
            if (control.busy()) return;
            const until = entry.run();
            if (until !== undefined) control.settle(until);
        });
    };
    const content = () => (
        <>
            <Show when={control.busy() ? 'busy' : props.icon}>{(name) => <Icon name={name()} />}</Show>
            <Show when={props.iconOnly !== true}>
                <span data-part="label">
                    <TextView text={props.label} />
                </span>
            </Show>
        </>
    );
    showTips();
    return (
        <Standalone state={control} kit="menu-button">
            <span
                data-icon-only={props.iconOnly === true ? '' : undefined}
                data-tip={props.iconOnly === true ? '' : undefined}
                data-busy={control.busy() ? '' : undefined}
                ref={(element: HTMLElement) => (root = element)}
                onPointerOver={reached}
                onPointerDown={reached}
                onFocusIn={reached}
                onPointerOut={left}
                onFocusOut={left}
            >
                <Show
                    when={isRowInReach()}
                    fallback={
                        <>
                            <div data-part="menus">
                                <button
                                    type="button"
                                    aria-expanded="false"
                                    aria-haspopup="menu"
                                    aria-label={string(props.label)}
                                    data-part="trigger"
                                >
                                    <span style="display: contents">{content()}</span>
                                </button>
                                <div role="menu" hidden popover="manual" data-part="menu" />
                            </div>
                            <div role="status" style={STATUS_STYLE} />
                        </>
                    }
                >
                    <InteractMenuButton
                        {...{
                            get items() {
                                return shown().map((entry) => entry.id);
                            },
                            get itemLabels() {
                                return Object.fromEntries(
                                    shown().map((entry) => [
                                        entry.id,
                                        entry.label === undefined ? '' : string(entry.label),
                                    ]),
                                );
                            },
                            get disabledItems() {
                                return shown()
                                    .filter((entry) => entry.disabled)
                                    .map((entry) => entry.id);
                            },
                            get label() {
                                return string(props.label);
                            },
                            get disabled() {
                                return props.disabled === true || control.busy();
                            },
                            item: (id: string | number) => {
                                const entry = entryOf(id);
                                return (
                                    <span data-part="item" data-tone={entry?.tone} data-command={entry?.command}>
                                        <Show when={entry?.icon}>{(name) => <Icon name={name()} />}</Show>
                                        <Show when={entry?.label}>{(label) => <TextView text={label()} />}</Show>
                                        <Show when={entry?.command === undefined ? undefined : kit.keys(entry.command)}>
                                            {(keys) => (
                                                <kbd data-part="keys" aria-hidden="true">
                                                    {keys()}
                                                </kbd>
                                            )}
                                        </Show>
                                    </span>
                                );
                            },
                            onAction: choose,
                        }}
                    >
                        {content()}
                    </InteractMenuButton>
                </Show>
            </span>
        </Standalone>
    );
}
