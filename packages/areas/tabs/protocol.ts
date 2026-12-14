import * as v from 'valibot';
import { chatOwner } from '@st/protocol';
import type { ActionSchemas, ChatOwner } from '@st/protocol';

export const VIEW = 'tabs.list';

// Home's id in every window.
export const HOME = 'home';

export type Kind = 'home' | 'chat' | 'page';

// TODO: a reply streaming, one finished while the tab was hidden, a failure (docs/design/tabs.md, stage 7).
export type Status = 'idle';

// A chat tab's: the character or group of the tree its session is in; null while it is in none.
export type Title = { owner: ChatOwner; name: string } | null;

export type Tab = { id: string; kind: Kind; session: string; title: Title; status: Status };

// `listOpen`: whether the tab list that stands in for the strip at narrow widths is open.
export type ListView = { tabs: Tab[]; active: string; listOpen: boolean };

const id = v.pipe(v.string(), v.minLength(1));

// `message`: the tab goes to that message; `opening`: to the tree's opening. Left out, a tab already in the tree stays
// where it is, and another goes where the tree's chat opens for it.
export const go = v.union([v.object({ message: id }), v.object({ opening: v.literal(true) })]);
export type Go = v.InferOutput<typeof go>;

export const actions = {
    'tabs.open': v.object({ chat: chatOwner, go: v.optional(go) }),
    'tabs.activate': v.object({ id }),
    'tabs.close': v.object({ id }),
    // `to`: the tab's index once moved; Home stays first.
    'tabs.move': v.object({ id, to: v.pipe(v.number(), v.integer(), v.minValue(1)) }),
    'tabs.showList': v.object({ open: v.boolean() }),
} satisfies ActionSchemas;
