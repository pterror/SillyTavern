import { createEffect, getOwner, runWithOwner } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Avatar, Button, Tabs } from '@st/kit';
import type { Placement, TabItem, View } from '@st/kit';
import { slotOf, toElement, viewOf } from '@st/kit/host';
import { chatName } from '@st/protocol';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { ListView, Tab } from '../protocol.ts';
import { groupActive } from './model.ts';
import type { TabsModel } from './model.ts';

export type { OldPage, PageLabel } from './model.ts';

// What old code words already (a tab's title, a translated label), as a Text.
const worded = (said: string): Text => text`${said as Data}`;

/**
 * The kit's `Tabs` for group `group`'s tabs, over `body`, the group's body, which keeps its identity. `animated`: the
 * resolved animated-thumbnails setting. `focused`: the group input goes to. `corner`: an element this strip holds at its
 * far end for as long as it is given; it is one element, so the strip given it takes it from where it was.
 */
export function TabStrip(props: {
    model: TabsModel;
    animated: () => boolean;
    list: ListView;
    group: string;
    focused: boolean;
    body: HTMLElement;
    corner?: HTMLElement | undefined;
}): JSX.Element {
    const tabs = () => props.model.tabsOf(props.list, props.group);
    const tabOf = (id: string) => props.list.tabs.find((tab) => tab.id === id);
    const owner = getOwner();
    // A chat tab's avatar, drawn once per tab and following its title, so a push of the list doesn't draw it anew.
    const avatars = new Map<string, View>();
    const avatarOf = (id: string) => {
        let avatar = avatars.get(id);
        if (avatar === undefined) {
            const title = () => tabOf(id)?.title ?? null;
            avatar = runWithOwner(owner, () =>
                viewOf(Avatar, {
                    get label() {
                        const chat = title();
                        return worded((chat && chatName(chat)) ?? '');
                    },
                    get of() {
                        return title()?.picture ?? { images: [], collage: false };
                    },
                    get animated() {
                        return props.animated();
                    },
                }),
            );
            avatars.set(id, avatar);
        }
        return avatar;
    };
    const item = (tab: Tab): TabItem => ({
        id: tab.id,
        label: worded(props.model.title(tab)),
        icon: props.model.icon(tab),
        picture: tab.kind === 'chat' && tab.title !== null ? avatarOf(tab.id) : undefined,
        pinned: tab.pinned,
        tentative: tab.preview,
    });
    // `tabs.move`'s index is among the group's other tabs.
    const reorder = (id: string, placement: Placement) => {
        const tab = tabOf(id);
        if (tab === undefined) return undefined;
        const others = tabs().filter((each) => each.id !== id);
        const to =
            'before' in placement
                ? others.findIndex((each) => each.id === placement.before)
                : others.findIndex((each) => each.id === placement.after) + 1;
        return props.model.move(tab, { group: props.group, to: Math.max(to, 0) });
    };
    const cornerPlace = document.createElement('div');
    cornerPlace.className = 'strip-corner';
    createEffect(
        () => props.corner,
        (held) => {
            if (held !== undefined) cornerPlace.append(held);
        },
    );
    const tabListButton = (
        <div>
            {toElement(
                viewOf(Button, {
                    label: worded(props.model.t('List All Tabs')),
                    icon: 'down',
                    iconOnly: true,
                    onPress: () => props.model.toggleTabList(tabListButton),
                }),
            )}
        </div>
    ) as HTMLDivElement;
    const on = (run: (tab: Tab) => void) => (id: string) => {
        const tab = tabOf(id);
        if (tab !== undefined) run(tab);
    };
    return toElement(
        viewOf(Tabs, {
            label: worded(props.model.t('Tabs')),
            get tabs() {
                return tabs().map(item);
            },
            get selected() {
                return groupActive(props.list, props.group);
            },
            get focused() {
                return props.focused;
            },
            manual: true,
            body: slotOf(props.body),
            onSelect: on((tab) => props.model.activate(tab)),
            onClose: on((tab) => props.model.close(tab)),
            onKeep: on((tab) => props.model.keep(tab)),
            onReorder: reorder,
            onMenu: (id, at) => {
                const tab = tabOf(id);
                if (tab !== undefined) props.model.openMenu(tab, at);
            },
            end: [
                viewOf(Button, {
                    label: worded(props.model.t('New tab')),
                    icon: 'add',
                    iconOnly: true,
                    onPress: () => props.model.newTab(props.group),
                }),
                slotOf(tabListButton),
                slotOf(cornerPlace),
            ],
        }),
    );
}
