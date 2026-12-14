import * as v from 'valibot';
import { chatOwner } from '@st/protocol';
import type { ActionSchemas, Avatar, ChatOwner } from '@st/protocol';

export const VIEW = 'tabs.list';

// Home's id in every window.
export const HOME = 'home';

export type Kind = 'home' | 'chat' | 'page';

// TODO: a reply streaming, one finished while the tab was hidden, a failure (docs/design/tabs.md, stage 7).
export type Status = 'idle';

// The character or group of the tree a chat tab's session is in, with its image; null while it is in none.
export type Title = { owner: ChatOwner; name: string; avatar: Avatar } | null;

// `page`: a page tab's page, by the id its area gives it. `bound`: the chat tab a page acts on, whose title is then
// `title`; null for a chat tab, Home, and a page bound to none. `subject`: the name of what a page edits; null for a tab
// that isn't a page or a page that edits nothing.
export type Tab = {
    id: string;
    kind: Kind;
    session: string;
    title: Title;
    subject: string | null;
    status: Status;
    page: string | null;
    bound: string | null;
};

// `listOpen`: whether the tab list that stands in for the strip at narrow widths is open; a tab made active closes it.
export type ListView = { tabs: Tab[]; active: string; listOpen: boolean };

// The outcome of `tabs.openPage`: the session of the page's tab, which the page's own actions act in.
export type OpenedPage = { session: string };

const id = v.pipe(v.string(), v.minLength(1));

// `message`: the tab goes to that message; `opening`: to the tree's opening. Left out, a tab already in the tree stays
// where it is, and another goes where the tree's chat opens for it.
export const go = v.union([v.object({ message: id }), v.object({ opening: v.literal(true) })]);
export type Go = v.InferOutput<typeof go>;

export const actions = {
    'tabs.open': v.object({ chat: chatOwner, go: v.optional(go) }),
    // Opens the page in a tab of its own, or activates the one it has for the binding. `from`: the tab it is opened
    // from: a page that acts on a chat is bound to that chat tab, or to the one a page tab it is opened from is bound to.
    'tabs.openPage': v.object({ page: id, from: id }),
    'tabs.activate': v.object({ id }),
    'tabs.close': v.object({ id }),
    // `to`: the tab's index once moved; Home stays first.
    'tabs.move': v.object({ id, to: v.pipe(v.number(), v.integer(), v.minValue(1)) }),
    'tabs.showList': v.object({ open: v.boolean() }),
} satisfies ActionSchemas;
