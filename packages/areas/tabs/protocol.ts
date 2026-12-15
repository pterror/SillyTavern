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
// neither its place nor how it is drawn.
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
};

// `active`: null while the window has no tabs. `listOpen`: whether the tab list that stands in for the strip at narrow
// widths is open; a tab made active closes it. `lastChat`: the chat tab the user was in last.
export type ListView = { tabs: Tab[]; active: string | null; listOpen: boolean; lastChat: string | null };

// The outcome of `tabs.openPage`: the session of the page's tab, which the page's own actions act in.
export type OpenedPage = { session: string };

const id = v.pipe(v.string(), v.minLength(1));

// `message`: the tab goes to that message; `opening`: to the tree's opening. Left out, a tab already in the tree stays
// where it is, and another goes where the tree's chat opens for it.
export const go = v.union([v.object({ message: id }), v.object({ opening: v.literal(true) })]);
export type Go = v.InferOutput<typeof go>;

export const actions = {
    // Shows the chat in the chat tab, made where the active tab is if there is none. From an empty tab, the chat tab
    // takes its place.
    'tabs.open': v.object({ chat: chatOwner, go: v.optional(go) }),
    // Opens the page in a tab right of `from`, the tab it is opened from, in its place if it is an empty tab, or last
    // when null; or activates a tab already showing it. `new`: always in a tab of its own, beside any others showing
    // it.
    'tabs.openPage': v.object({ page: id, from: v.nullable(id), new: v.optional(v.boolean()) }),
    // Adds an empty tab right of the active one.
    'tabs.new': v.object({}),
    'tabs.activate': v.object({ id }),
    // The chat tab the page tab `id` acts on; null: the chat tab the user was in last.
    'tabs.target': v.object({ id, target: v.nullable(id) }),
    'tabs.close': v.object({ id }),
    // Closes the tabs other than `of`, those right of it, or all of them, except pinned tabs.
    'tabs.closeMany': v.union([
        v.object({ which: v.picklist(['others', 'right']), of: id }),
        v.object({ which: v.literal('all') }),
    ]),
    'tabs.pin': v.object({ id, pinned: v.boolean() }),
    // `to`: the tab's index once moved.
    'tabs.move': v.object({ id, to: v.pipe(v.number(), v.integer(), v.minValue(0)) }),
    'tabs.showList': v.object({ open: v.boolean() }),
} satisfies ActionSchemas;
