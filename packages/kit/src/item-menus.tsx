import { Show, createMemo } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { Text } from '@st/protocol/text';
import type { createSettle } from './field.tsx';
import { Icon } from './icons.tsx';
import { TextView, useKit, useTextString } from './text.tsx';
import { toneOf } from './tone.ts';
import type { IconName, MenuAction, Tone } from './api.ts';

type Entry = {
    readonly label: Text | undefined;
    readonly icon: IconName | undefined;
    readonly tone: Tone;
    readonly command: string | undefined;
    readonly disabled: boolean;
    readonly run: () => PromiseLike<unknown> | void;
};

/**
 * The menus of a grid's actions cells, in the props interact's grid and treegrid take (`submenus`, `menuItemLabels`,
 * `disabledMenuItems`), from each item's `actions`; `MenuItem` draws one of their items, which interact asks the
 * grid's `item` slot for as it asks for the grid's own (`isItem` tells them apart), and `choose` runs one (the
 * `menuAction` event). Menu items share one namespace across the grid's items, so each is named by its item and its
 * place in the item's menu.
 */
export function itemMenus(
    items: () => readonly string[],
    actions: () => ((id: string) => readonly MenuAction[]) | undefined,
    control: ReturnType<typeof createSettle>,
) {
    const kit = useKit();
    const string = useTextString();
    const menus = createMemo(() => {
        const of = actions();
        const entries = new Map<string, Entry>();
        const submenus: Record<string, string[]> = {};
        for (const item of of === undefined ? [] : items()) {
            submenus[item] = (of?.(item) ?? []).map((action, at) => {
                const id = `${item}\u0000${at}`;
                if ('command' in action) {
                    const command = kit.command(action.command);
                    entries.set(id, {
                        label: command?.label,
                        icon: command?.icon,
                        tone: toneOf(command?.label),
                        command: action.command,
                        disabled: command === undefined,
                        run: () => command?.run(),
                    });
                } else {
                    entries.set(id, {
                        label: action.label,
                        icon: action.icon,
                        tone: toneOf(action.label, action.tone),
                        command: undefined,
                        disabled: action.disabled === true,
                        run: action.onPress,
                    });
                }
                return id;
            });
        }
        return { entries, submenus };
    });
    const entryOf = (id: string | number) => menus().entries.get(String(id));
    const MenuItem = (props: { id: string | number }): JSX.Element => {
        const entry = () => entryOf(props.id);
        return (
            <span data-part="item-label" data-tone={entry()?.tone} data-command={entry()?.command}>
                <Show when={entry()?.icon}>{(name) => <Icon name={name()} />}</Show>
                <Show when={entry()?.label}>{(label) => <TextView text={label()} />}</Show>
            </span>
        );
    };
    return {
        submenus: () => menus().submenus,
        menuItemLabels: () =>
            Object.fromEntries(
                [...menus().entries].map(([id, entry]) => [id, entry.label === undefined ? '' : string(entry.label)]),
            ),
        disabledMenuItems: () => [...menus().entries].flatMap(([id, entry]) => (entry.disabled ? [id] : [])),
        MenuItem,
        isItem: (id: string | number) => menus().entries.has(String(id)),
        choose: (effect: { action: string | number }) => {
            const entry = entryOf(effect.action);
            if (entry === undefined || entry.disabled || control.busy()) return;
            // Run once the press that chose it is over: a dialog the item opens would take that press's release for a
            // press outside it, and close.
            setTimeout(() => {
                if (control.busy()) return;
                const until = entry.run();
                if (until !== undefined) control.settle(until);
            });
        },
    };
}
