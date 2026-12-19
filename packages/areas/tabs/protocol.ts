import * as v from 'valibot';
import { chatOwner } from '@st/protocol';
import type { ActionSchemas, Avatar, ChatOwner } from '@st/protocol';

export const VIEW = 'tabs.list';

// `new`: an empty tab showing recent chats and things to open; opening something from it replaces it.
export type Kind = 'new' | 'chat' | 'page';

// TODO: add streaming, finished-while-hidden and failed states (docs/design/tabs.md, stage 7).
export type Status = 'idle';

// Character or group owning the tree of a chat tab's session, with its image; null if the session is in no tree.
export type Title = { owner: ChatOwner; name: string; avatar: Avatar } | null;

// `session`: null for an empty tab. `title`: chat tabs only. `page`: page id, as its area defines it. `subject`: name
// of what a page edits; null for non-page tabs and pages that edit nothing. `actsOn`: for a page acting on a chat, the
// user-picked `target`, else the last active chat tab; null otherwise. `pinned`: survives `tabs.closeMany`; doesn't
// change position or rendering. `preview`: the group's preview tab, replaced by the next plain open
// (docs/design/tabs.md, "Opening"). `group`: id of the group whose strip holds it, in `area`.
export type Tab = {
    id: string;
    kind: Kind;
    session: string | null;
    title: Title;
    subject: string | null;
    status: Status;
    page: string | null;
    actsOn: string | null;
    target: string | null;
    pinned: boolean;
    preview: boolean;
    group: string;
    area: Area;
};

// `main`, or a side area along the window's left, right or bottom edge.
export type Side = 'left' | 'right' | 'bottom';
export type Area = 'main' | Side;
// Side of a group where a split puts the new group.
export type Direction = 'left' | 'right' | 'up' | 'down';

// Group: one tab strip; `tabs` are ids in strip order; `active` is null when it has no tabs. Split: children side by
// side (`row`) or stacked (`column`); `sizes` are child shares summing to 1.
export type NodeView =
    | { type: 'group'; id: string; tabs: string[]; active: string | null }
    | { type: 'split'; dir: 'row' | 'column'; children: NodeView[]; sizes: number[] };

// `tabs`: main's first, each group's in strip order. `areas`: null for a side area with no tabs. `focus`: last
// focused group. `active`: the focused group's active tab, or null. `shown`: whether a side area is rendered. `size`:
// side area width (bottom: height), in CSS pixels. `listOpen`: whether the tab list that replaces the strips at
// narrow widths is open; activating a tab closes it. `lastChat`: last active chat tab.
export type ListView = {
    tabs: Tab[];
    areas: Record<'main', NodeView> & Record<Side, NodeView | null>;
    focus: string;
    active: string | null;
    shown: Record<Side, boolean>;
    size: Record<Side, number>;
    listOpen: boolean;
    lastChat: string | null;
};

// Outcome of `tabs.openPage`: the page tab's session, which the page's own actions run in.
export type OpenedPage = { session: string };

const id = v.pipe(v.string(), v.minLength(1));
const area = v.picklist(['main', 'left', 'right', 'bottom']);
const side = v.picklist(['left', 'right', 'bottom']);
const index = v.pipe(v.number(), v.integer(), v.minValue(0));

// `message`: go to that message; `opening`: go to the tree's opening. Omitted: a tab already in the tree stays put;
// otherwise it goes where the tree's chat opens.
export const go = v.union([v.object({ message: id }), v.object({ opening: v.literal(true) })]);
export type Go = v.InferOutput<typeof go>;

export const actions = {
    // Shows the chat in the window's chat tab, creating it in main if missing. If main's group shows an empty tab, the
    // chat tab replaces it. `preview`: true for a plain open (a new chat tab replaces the group's preview tab); false
    // for an open with a modifier (the chat tab becomes permanent); omitted, an existing chat tab is unchanged and a
    // new one is permanent. A window has one chat tab until chats render per tab (docs/design/tabs.md, stage 6).
    'tabs.open': v.object({ chat: chatOwner, go: v.optional(go), preview: v.optional(v.boolean()) }),
    // Activates an existing tab of the page: with `subject`, the one whose subject has that key (`Subject`); else the
    // most recently active. If none, opens the page in `area`, defaulting to the area it was last in, then
    // `PageSpec.area`, then main. Position: next to `from` (the opening tab) if it is in that area, else next to the
    // group's active tab; it replaces an empty tab, else goes right of it. `preview`: a plain open; reuses the group's
    // preview tab (and its session) if it shows this page, else replaces it. `new`: always a new permanent tab.
    'tabs.openPage': v.object({
        page: id,
        from: v.nullable(id),
        new: v.optional(v.boolean()),
        area: v.optional(area),
        preview: v.optional(v.boolean()),
        subject: v.optional(id),
    }),
    // Makes a preview tab permanent, e.g. when the user types in it or double-clicks its title.
    'tabs.keep': v.object({ id }),
    // Adds an empty tab right of the active tab of `group` (default: the focused group).
    'tabs.new': v.object({ group: v.optional(id) }),
    'tabs.activate': v.object({ id }),
    // Sets the chat tab the page tab `id` acts on; null: the last active chat tab.
    'tabs.target': v.object({ id, target: v.nullable(id) }),
    'tabs.close': v.object({ id }),
    // `others`/`right`: closes the tabs of `of`'s group other than `of`, or those right of it. `all`: closes every tab
    // of `group` (default: the focused group). Pinned tabs stay.
    'tabs.closeMany': v.union([
        v.object({ which: v.picklist(['others', 'right']), of: id }),
        v.object({ which: v.literal('all'), group: v.optional(id) }),
    ]),
    'tabs.pin': v.object({ id, pinned: v.boolean() }),
    // Moves the tab into `group`, else into the group of `area` that opens land in (created if missing), else within
    // its own group, at index `to`, and activates it.
    'tabs.move': v.object({ id, group: v.optional(id), area: v.optional(area), to: index }),
    // Moves the tab into a new group on side `side` of `group`.
    'tabs.split': v.object({ id, group: id, side: v.picklist(['left', 'right', 'up', 'down']) }),
    // Sets the child shares of the split at `path` (child indexes from `area`'s root); scaled to sum to 1.
    'tabs.resize': v.object({ area, path: v.array(index), sizes: v.array(v.pipe(v.number(), v.finite())) }),
    // Shows or hides a side area that has tabs; hiding keeps its tabs.
    'tabs.showArea': v.object({ area: side, shown: v.boolean() }),
    // Side area width (bottom: height), in CSS pixels; clamped to `SIZE`.
    'tabs.sizeArea': v.object({ area: side, size: v.pipe(v.number(), v.finite()) }),
    'tabs.showList': v.object({ open: v.boolean() }),
} satisfies ActionSchemas;
