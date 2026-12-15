import * as v from 'valibot';
import { chatOwner } from '@st/protocol';
import type { ActionSchemas, Avatar, ChatOwner } from '@st/protocol';

export const VIEW = 'tabs.list';

// `new`: an empty tab, which shows recent chats and what to open; opening something from it turns it into that.
export type Kind = 'new' | 'chat' | 'page';

// TODO: a reply streaming, one finished while the tab was hidden, a failure (docs/design/tabs.md, stage 7).
export type Status = 'idle';

// The character or group of the tree a chat tab's session is in, with its image; null while it is in none.
export type Title = { owner: ChatOwner; name: string; avatar: Avatar } | null;

// `session`: null for an empty tab. `title`: a chat tab's. `page`: a page tab's page, by the id its area gives it.
// `subject`: the name of what a page edits; null for a tab that isn't a page or a page that edits nothing.
// `actsOn`: the chat tab a page acting on a chat acts on: `target`, the one the user picked for it, else the chat tab
// the user was in last; null for any other tab. `pinned`: closing several tabs at once leaves it open; it changes
// neither its place nor how it is drawn. `preview`: the group's preview tab, which the next plain open replaces
// (docs/design/tabs.md, "Opening"). `group`: the group whose strip it is in, in the area `area`.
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

// Where a tab is: the main area, or a side area along the window's left, right or bottom edge.
export type Side = 'left' | 'right' | 'bottom';
export type Area = 'main' | Side;
// Which side of a group a split puts the new group.
export type Direction = 'left' | 'right' | 'up' | 'down';

// A group: one tab strip, its tabs by id in its order, and the body of its active one (null while it has no tabs). A
// split: groups side by side (`row`) or one over another (`column`), `sizes` each child's share, summing to 1.
export type NodeView =
    | { type: 'group'; id: string; tabs: string[]; active: string | null }
    | { type: 'split'; dir: 'row' | 'column'; children: NodeView[]; sizes: number[] };

// `tabs`: every tab, main's first, each group's in its strip's order. `areas`: each area's groups; a side area's is
// null while it holds no tabs. `focus`: the group the user was in last. `active`: the window's active tab, the focused
// group's; null while it has no tabs. `shown`: whether a side area is drawn. `size`: a side area's width, the bottom
// one's height, in CSS pixels. `listOpen`: whether the tab list that stands in for the strips at narrow widths is
// open; a tab made active closes it. `lastChat`: the chat tab the user was in last.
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

// The outcome of `tabs.openPage`: the session of the page's tab, which the page's own actions act in.
export type OpenedPage = { session: string };

const id = v.pipe(v.string(), v.minLength(1));
const area = v.picklist(['main', 'left', 'right', 'bottom']);
const side = v.picklist(['left', 'right', 'bottom']);
const index = v.pipe(v.number(), v.integer(), v.minValue(0));

// `message`: the tab goes to that message; `opening`: to the tree's opening. Left out, a tab already in the tree stays
// where it is, and another goes where the tree's chat opens for it.
export const go = v.union([v.object({ message: id }), v.object({ opening: v.literal(true) })]);
export type Go = v.InferOutput<typeof go>;

export const actions = {
    // Shows the chat in the chat tab, made in the main area if there is none. When the main area's group shows an
    // empty tab, the chat tab takes its place. `preview`: true for a plain open, which makes a new chat tab the
    // group's preview tab, in the place of the one it had; false for an open with a modifier, which makes the chat tab
    // permanent; left out, a chat tab stays as it is and a new one is permanent. The window keeps one chat tab until
    // chats are drawn per tab (docs/design/tabs.md, stage 6), so no open makes a second.
    'tabs.open': v.object({ chat: chatOwner, go: v.optional(go), preview: v.optional(v.boolean()) }),
    // Shows a tab of the page: with `subject`, the one whose subject has that key (`Subject`); without, the one the
    // user was in last. Else opens the page in `area`, by default the area its tab was last in, else the page's own
    // (`PageSpec.area`), else main. It opens where `from`, the tab it is opened from, is when that is in the area, else
    // where the area's group's active tab is: in an empty tab's place, else right of it. `preview`: a plain open, which
    // shows it in the group's preview tab, that tab's session kept when it shows the page already, else replaced in its
    // place. `new`: always in a permanent tab of its own, beside any others showing it.
    'tabs.openPage': v.object({
        page: id,
        from: v.nullable(id),
        new: v.optional(v.boolean()),
        area: v.optional(area),
        preview: v.optional(v.boolean()),
        subject: v.optional(id),
    }),
    // Makes a preview tab permanent: the user typed in it or double-clicked its title.
    'tabs.keep': v.object({ id }),
    // Adds an empty tab right of the active tab of `group`, the focused group by default.
    'tabs.new': v.object({ group: v.optional(id) }),
    'tabs.activate': v.object({ id }),
    // The chat tab the page tab `id` acts on; null: the chat tab the user was in last.
    'tabs.target': v.object({ id, target: v.nullable(id) }),
    'tabs.close': v.object({ id }),
    // Closes the tabs of `of`'s group other than it, or those right of it; or all of `group`'s, the focused group's by
    // default. Pinned tabs stay.
    'tabs.closeMany': v.union([
        v.object({ which: v.picklist(['others', 'right']), of: id }),
        v.object({ which: v.literal('all'), group: v.optional(id) }),
    ]),
    'tabs.pin': v.object({ id, pinned: v.boolean() }),
    // Moves the tab into `group`, or into the group of `area` opens land in (made if it has none), else within its own
    // group; `to`: its index there. It is shown there.
    'tabs.move': v.object({ id, group: v.optional(id), area: v.optional(area), to: index }),
    // Moves the tab into a new group the `side` side of `group`.
    'tabs.split': v.object({ id, group: id, side: v.picklist(['left', 'right', 'up', 'down']) }),
    // The children's shares of the split at `path`, the child indexes from `area`'s root; scaled to sum to 1.
    'tabs.resize': v.object({ area, path: v.array(index), sizes: v.array(v.pipe(v.number(), v.finite())) }),
    // Draws a side area that holds tabs, or stops drawing it, keeping its tabs.
    'tabs.showArea': v.object({ area: side, shown: v.boolean() }),
    // A side area's width, the bottom one's height, in CSS pixels; kept within bounds.
    'tabs.sizeArea': v.object({ area: side, size: v.pipe(v.number(), v.finite()) }),
    'tabs.showList': v.object({ open: v.boolean() }),
} satisfies ActionSchemas;
