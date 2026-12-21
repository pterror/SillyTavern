import { getOwner, runWithOwner } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Avatar, Button, Tabs } from '@st/kit';
import type { MenuAction, Placement, TabItem, View } from '@st/kit';
import { slotOf, toElement, viewOf } from '@st/kit/host';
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
 * resolved animated-thumbnails setting. `focused`: the group input goes to. `iconsOnly`: the user's `tab_icons_only`.
 */
export function TabStrip(props: {
    model: TabsModel;
    animated: () => boolean;
    iconsOnly: () => boolean;
    list: ListView;
    group: string;
    focused: boolean;
    body: HTMLElement;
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
                        return worded(title()?.name ?? '');
                    },
                    get of() {
                        return title()?.avatar ?? { images: [], collage: false };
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
    const actions = (id: string): readonly MenuAction[] => {
        const tab = tabOf(id);
        return tab === undefined
            ? []
            : props.model.actionsOf(tab).map(({ label, run }) => ({ label: worded(label), onPress: run }));
    };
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
            get iconsOnly() {
                return props.iconsOnly();
            },
            manual: true,
            body: slotOf(props.body),
            onSelect: on((tab) => props.model.activate(tab)),
            onClose: on((tab) => props.model.close(tab)),
            onKeep: on((tab) => props.model.keep(tab)),
            onReorder: reorder,
            actions,
            end: viewOf(Button, {
                label: worded(props.model.t('New tab')),
                icon: 'add',
                iconOnly: true,
                onPress: () => props.model.newTab(props.group),
            }),
        }),
    );
}
