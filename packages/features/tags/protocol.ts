import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';
import type { NameStyles } from '@st/protocol/name-styles';
import type { Data } from '@st/protocol/text';

// The tag manager.
export const PAGE: PageSpec = { id: 'tags', actsOnChat: false };

// `ManagerView`.
export const VIEW = 'tags';
// `OnView`: the tags of what the session's last `tags.show` named.
export const ON_VIEW = 'tags.on';
// `FoundView`: what the session's last `tags.find` found.
export const FOUND_VIEW = 'tags.found';

// Whether a tag is a folder in the character list, as tags store it. The characters of a closed one show only in it.
export const FOLDERS = ['NONE', 'OPEN', 'CLOSED'] as const;
export type Folder = (typeof FOLDERS)[number];

export const SORTS = ['manual', 'alphabetical', 'by_entries'] as const;
export type Sort = (typeof SORTS)[number];

// `thing`: whose name style draws its name. `personal`: its uses are personal by default (else public: written into the
// character's card). `hidden`: not shown on character cards.
export type Tag = {
    id: string;
    name: Data;
    thing: string;
    folder: Folder;
    hidden: boolean;
    personal: boolean;
};

// `count`: the characters it is on, `approximate` when only some were counted.
export type Row = Tag & { count: number; approximate: boolean };

// `own`: made or renamed in this tab and not among `rows` yet. `more`: `yes` when more follow; `far` when the search
// went through many tags without a match, so going on is the user's choice; `no` at the end. `failed`: moves that were
// accepted while the order was being rewritten and then couldn't be done.
export type ManagerView = {
    rows: Row[];
    own: Row[];
    sort: Sort;
    search: string;
    more: 'yes' | 'far' | 'no';
    failed: string[];
    nameStyles: NameStyles;
};

// How a character uses one of its tags: `public` (written into its card) or personal, `switched` from the tag's
// default on this character.
export type Use = { public: boolean; switched: boolean };

// `of`: the character, null for ids given. In the order they were assigned or given, without those that are gone.
export type OnView = { of: string | null; tags: { tag: Tag; use: Use }[]; nameStyles: NameStyles } | null;

// `exact`: whether there is a tag of just that name, listed or not.
export type FoundView = { search: string; tags: Tag[]; exact: boolean; nameStyles: NameStyles } | null;

export const NAME_MAX = 200;
export const FIND_MAX = 50;
export const PRUNE_MAX = 500;
const SHOWN_MAX = 500;

const id = v.pipe(v.string(), v.minLength(1), v.maxLength(200));
const character = v.pipe(v.string(), v.regex(/^[1-9]\d*$/));
const name = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(NAME_MAX));
const search = v.pipe(v.string(), v.maxLength(NAME_MAX));

export const actions = {
    'tags.search': v.object({ search }),
    // Kept for every list of tags.
    'tags.sort': v.object({ sort: v.picklist(SORTS) }),
    'tags.more': v.object({}),
    // Outcome: `Made`. It is named "New Tag", or that and something after it.
    'tags.create': v.object({}),
    'tags.edit': v.object({
        id,
        name: v.optional(name),
        folder: v.optional(v.picklist(FOLDERS)),
        hidden: v.optional(v.boolean()),
        personal: v.optional(v.boolean()),
    }),
    // Next to `anchor`. In another order, that makes the order shown the manual one.
    'tags.move': v.object({ id, anchor: id, side: v.picklist(['before', 'after']) }),
    // Outcome: `Deleted`. With `mergeInto`, that tag takes its characters over.
    'tags.delete': v.object({ id, mergeInto: v.nullable(id) }),
    'tags.dismissFailed': v.object({}),
    // Outcome: how many tags no character has.
    'tags.unused': v.object({}),
    // Deletes at most `limit` tags no character has. Outcome: how many it did.
    'tags.prune': v.object({ limit: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(PRUNE_MAX)) }),
    // Outcome: `BackupFile`.
    'tags.backup': v.object({}),
    // Sent with a backup's file. Outcome: `Restored`. `overwrite`: what the backup says of a tag replaces what it is.
    'tags.restore': v.object({ overwrite: v.boolean() }),
    'tags.show': v.object({
        of: v.union([v.object({ character }), v.object({ ids: v.pipe(v.array(id), v.maxLength(SHOWN_MAX)) })]),
    }),
    // Tags with `search` in their name, one of just that name first. `others`: without those `tags.show` shows.
    'tags.find': v.object({ search, others: v.optional(v.boolean(), false) }),
    // Outcome: `Made`, the tag of that name, created if there is none.
    'tags.named': v.object({ name }),
    // Gives a character the tag of that name, created if there is none.
    'tags.assign': v.object({ character, name }),
    'tags.unassign': v.object({ character, id }),
    'tags.use': v.object({ character, id, public: v.boolean() }),
} satisfies ActionSchemas;

export type Made = { id: string };
// `into`: the name of the tag that took its characters, which may be one the chosen tag had been merged into itself.
export type Deleted = { into: string | null };
export type BackupFile = { fileName: string; json: string };
// `warnings`: what of the backup wasn't restored, one per line.
export type Restored = { warnings: string[] };
