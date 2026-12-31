import * as v from 'valibot';
import { chatStart, entityId, messageId } from '@st/protocol';
import type { ActionSchemas, Chat } from '@st/protocol';

export const VIEW = 'tabs.list';

// `new`: an empty tab showing recent chats and things to open; opening something from it replaces it. `layout`: a grid
// of groups; only in the window's root group.
export type Kind = 'new' | 'chat' | 'page' | 'layout';

// TODO: add streaming, finished-while-hidden and failed states.
export type Status = 'idle';

// `session`: null for an empty tab and a layout tab. `title`: the chat a chat tab shows, at the point it is at; null if it
// shows none, and for other tabs. `page`: page id, as its feature defines it. `subject`: name of what a page edits; null
// for non-page tabs and pages that edit nothing. `subjectKey`: its key (`Subject`), if it has one. `actsOn`: for a page acting on a chat, the user-picked `target`, else
// the last active chat tab; null otherwise. `pinned`: survives
// `tabs.closeMany`; doesn't change position or rendering. `preview`: the group's preview tab, replaced by the next
// plain open. `group`: id of the group whose strip holds it. `layout`: layout tabs only.
export type Tab = {
    id: string;
    kind: Kind;
    session: string | null;
    title: Chat | null;
    subject: string | null;
    subjectKey: string | null;
    status: Status;
    page: string | null;
    actsOn: string | null;
    target: string | null;
    pinned: boolean;
    preview: boolean;
    group: string;
    layout: { name: string; grid: GridView } | null;
};

// Side of a group where a split puts the new group.
export type Direction = 'left' | 'right' | 'up' | 'down';
export type Axis = 'rows' | 'cols';

// `tabs`: ids in strip order; `active` is null when it has no tabs. `collapsed`: drawn as a stand-in, tabs kept.
export type GroupView = { type: 'group'; id: string; tabs: string[]; active: string | null; collapsed: boolean };
// `rows`, `cols`: track shares, each axis summing to 1; `cells` tile them. A cell covers `rowSpan` rows from `row` and
// `colSpan` cols from `col`.
export type GridView = {
    type: 'grid';
    rows: number[];
    cols: number[];
    cells: { row: number; col: number; rowSpan: number; colSpan: number; node: GroupView | GridView }[];
};

// `tabs`: every tab, root's first, then each layout tab's groups' in strip order. `root`: the window's top strip.
// `focus`: the focused group: in the shown layout tab if root's active tab is one, else root. `active`: the focused
// group's active tab, or null. `lastChat`: last active chat tab. `canReopen`: whether `tabs.reopen` has a tab to reopen.
export type ListView = {
    tabs: Tab[];
    root: GroupView;
    focus: string;
    active: string | null;
    lastChat: string | null;
    canReopen: boolean;
};

// Outcome of `tabs.openPage`: the page tab's session, which the page's own actions run in.
export type OpenedPage = { session: string };

const id = v.pipe(v.string(), v.minLength(1));
const index = v.pipe(v.number(), v.integer(), v.minValue(0));
const name = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100));

export const actions = {
    // Shows a point of a history in a chat tab. A tab already there is activated, the most recently active first.
    // Otherwise the tab opened from goes there if it is empty or a chat tab in no chat; else it opens beside it. `at`: a
    // message, or null for the history's start; omitted, anywhere in the history will do, and a new tab goes where the
    // history was used last. `preview`: a plain open; it goes in the group's preview tab. `new`: always another tab.
    // `from`: the content tab opened from, in place of the focused group's active one (a launcher in an unfocused group).
    'tabs.open': v.object({
        history: entityId,
        at: v.optional(v.nullable(messageId)),
        preview: v.optional(v.boolean()),
        new: v.optional(v.boolean()),
        from: v.optional(id),
    }),
    // Starts a chat (`chats.start`) in a chat tab, placed and shown as `tabs.open` does.
    'tabs.startChat': v.object({
        ...chatStart.entries,
        preview: v.optional(v.boolean()),
        new: v.optional(v.boolean()),
        from: v.optional(id),
    }),
    // Activates an existing tab of the page: with `subject`, the one whose subject has that key (`Subject`); else the
    // most recently active. If none, opens the page in the group of `from` (the opening content tab), else in the
    // focused group: it replaces `from` if that is an empty tab, else goes right of it; without `from`, last.
    // `preview`: a plain open; reuses the group's preview tab (and its session) if it shows this page, else replaces
    // it. `new`: always a new permanent tab.
    'tabs.openPage': v.object({
        page: id,
        from: v.nullable(id),
        new: v.optional(v.boolean()),
        preview: v.optional(v.boolean()),
        subject: v.optional(id),
    }),
    // Makes a preview tab permanent, e.g. when the user types in it or double-clicks its title.
    'tabs.keep': v.object({ id }),
    // Adds an empty tab right of the active tab of `group` (default: the focused group).
    'tabs.new': v.object({ group: v.optional(id) }),
    // Adds a layout tab right of root's active tab, holding one empty group, and shows it.
    'tabs.newLayout': v.object({ name }),
    // Renames a layout tab.
    'tabs.rename': v.object({ id, name }),
    'tabs.activate': v.object({ id }),
    // Sets the chat tab the page tab `id` acts on; null: the last active chat tab.
    'tabs.target': v.object({ id, target: v.nullable(id) }),
    // Closing a layout tab closes the tabs in it.
    'tabs.close': v.object({ id }),
    // Opens the tab closed last where it was, as it was; again, the one closed before it.
    'tabs.reopen': v.object({}),
    // Opens another tab beside it at the same place, with the same settings.
    'tabs.duplicate': v.object({ id }),
    // `others`/`right`: closes the tabs of `of`'s group other than `of`, or those right of it. `all`: closes every tab
    // of `group` (default: the focused group). Pinned tabs stay.
    'tabs.closeMany': v.union([
        v.object({ which: v.picklist(['others', 'right']), of: id }),
        v.object({ which: v.literal('all'), group: v.optional(id) }),
    ]),
    'tabs.pin': v.object({ id, pinned: v.boolean() }),
    // Moves the tab into `group` (default: its own) at index `to`, and activates it. A layout tab stays in root.
    'tabs.move': v.object({ id, group: v.optional(id), to: index }),
    // Moves the content tab into a new group on side `side` of `group`, a group of a layout tab.
    'tabs.split': v.object({ id, group: id, side: v.picklist(['left', 'right', 'up', 'down']) }),
    // Closes the group's tabs, pinned ones included, and gives its space to its neighbors.
    'tabs.closeGroup': v.object({ group: id }),
    'tabs.collapse': v.object({ group: id, collapsed: v.boolean() }),
    // Sets the track shares along `axis` of the grid at `path` (cell indexes from layout tab `layout`'s grid); scaled
    // to sum to 1.
    'tabs.resize': v.object({
        layout: id,
        path: v.array(index),
        axis: v.picklist(['rows', 'cols']),
        sizes: v.array(v.pipe(v.number(), v.finite())),
    }),
} satisfies ActionSchemas;
