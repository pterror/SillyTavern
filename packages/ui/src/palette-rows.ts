import type { Where } from '@st/kit';
import { iconClass, whereOf } from '@st/kit/host';
import type { Command } from '@st/page/commands';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { TabAction, TabsModel } from '@st/tabs/page';
import type { ListView, Tab } from '@st/tabs/protocol';

type Person = { id: string; name: Data };

/** Commands offered where messages are, before anything is typed; those that apply, up to `OFFERED`. */
const WITH_MESSAGES = [
    'chat.stop',
    'chat.undo',
    'chat.regenerate',
    'chat.continue',
    'chat.editLast',
    'message.edit',
    'message.delete',
    'message.deleteOne',
    'message.branch',
    'chat.notes',
    'message.character',
];
const OFFERED = 6;

/** The palette's rows beside its commands: what the shown tab offers, the open tabs, and people to go to. */
export function paletteRows(options: {
    tabs: () => TabsModel;
    shownActions: () => (tab: Tab) => readonly TabAction[];
    recent: () => readonly Person[];
    find: (name: string) => Promise<readonly Person[]>;
    goLast: (character: string, where: Where) => void;
    /** The ids of the commands that can be run now. */
    available: () => ReadonlySet<string>;
    t: (text: Text) => string;
}) {
    const { tabs, recent, find, goLast, available, t } = options;
    const list = (): ListView | undefined => tabs().view();
    const content = () => (list()?.tabs ?? []).filter(({ kind }) => kind !== 'layout');
    const tabRow = (tab: Tab): Command => ({
        id: `openTab.${tab.id}`,
        label: tabs().title(tab),
        note: t(tab.id === list()?.active ? text`This Tab` : text`Open Tab`),
        category: t(text`Tabs`),
        icon: iconClass(tabs().icon(tab)),
        run: () => {
            tabs().activate(tab);
        },
    });
    // Who a tab with messages is with, if with one alone: they are listed as that tab.
    const inTabs = () =>
        new Set(content().flatMap(({ title }) => (title?.people.length === 1 ? title.people.map(({ id }) => id) : [])));
    const personRows = (people: readonly Person[]): Command[] => {
        const open = inTabs();
        return people
            .filter(({ id }) => !open.has(id))
            .map(({ id, name }) => ({
                id: `person.${id}`,
                label: name,
                note: t(text`Last Message`),
                category: t(text`Characters`),
                icon: iconClass('characters'),
                run: (event) => {
                    goLast(id, whereOf(event as MouseEvent | KeyboardEvent));
                },
            }));
    };
    const here = (): readonly (Command | string)[] => {
        const tab = content().find(({ id }) => id === list()?.active);
        if (tab === undefined) return [];
        if (tab.kind === 'chat') {
            const now = available();
            return WITH_MESSAGES.filter((id) => now.has(id)).slice(0, OFFERED);
        }
        return options
            .shownActions()(tab)
            .map(({ name, ...action }) => ({ id: `here.${name}`, category: t(text`Tabs`), ...action }));
    };
    // A page's own command goes to its tab; one that edits something has no other way there.
    const isOnlyWay = (tab: Tab) => tab.kind !== 'page' || tab.subject !== null;
    return {
        untyped: () => [here(), content().map(tabRow), personRows(recent())],
        first: () => {
            const ofTab = content().find(({ id }) => id === list()?.active)?.kind === 'chat' ? [] : here();
            return [
                ...content().filter(isOnlyWay).map(tabRow),
                ...ofTab.filter((row): row is Command => typeof row !== 'string'),
                ...personRows(recent()),
            ];
        },
        search: async (name: string) => personRows(await find(name)),
        tabs: () => content().map(tabRow),
    };
}
