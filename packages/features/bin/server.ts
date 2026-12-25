import { actions, queries } from './protocol.ts';
import type { Inside, Item, Thing } from './protocol.ts';
import { defineFeature } from '@st/server-ui';
import type { ActionResult, User } from '@st/server-ui';

export type Ports = {
    list(user: User, page: { after: string | null; limit: number }): Promise<Item[]>;
    contents(user: User, thing: Thing, page: { after: Thing | null; limit: number }): Promise<Inside[] | null>;
    // `gone`: `thing` isn't in the bin. `inside`: the chat or line it was in is there too, and has to come back first.
    restore(user: User, thing: Thing): Promise<'ok' | 'gone' | 'inside'>;
    // False if `thing` isn't in the bin.
    empty(user: User, thing: Thing): Promise<boolean>;
    emptyAll(user: User): Promise<void>;
};

const GONE: ActionResult = { rejected: 'That is no longer in the recycle bin.' };
const INSIDE: ActionResult = { rejected: 'What it was in is in the recycle bin too. Restore that first.' };
const DONE: ActionResult = { changed: [] };

export const binFeature = (ports: Ports) =>
    defineFeature({
        schemas: actions,
        views: {},
        querySchemas: queries,
        queries: {
            'bin.list': async ({ user }, page) => ports.list(user, page),
            'bin.contents': async ({ user }, { thing, ...page }) => ports.contents(user, thing, page),
        },
        saves: { 'bin.empty': 'files', 'bin.emptyAll': 'files' },
        actions: {
            'bin.restore': async ({ user }, { thing }) =>
                ({ ok: DONE, gone: GONE, inside: INSIDE })[await ports.restore(user, thing)],
            'bin.empty': async ({ user }, { thing }) => ((await ports.empty(user, thing)) ? DONE : GONE),
            'bin.emptyAll': async ({ user }) => {
                await ports.emptyAll(user);
                return DONE;
            },
        },
    });
