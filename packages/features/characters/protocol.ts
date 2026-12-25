import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';

// Character list page tab. The list is read through the character repository's routes, and its state lives in the tab
// session's view settings (`character_list/…`).
export const PAGE: PageSpec = { id: 'characters', actsOnChat: false };

export const LISTS = ['characters', 'personas'] as const;
export type List = (typeof LISTS)[number];

const id = v.pipe(v.string(), v.regex(/^[1-9]\d*$/));

export const actions = {
    // To the recycle bin, all of them or, if one is gone, none. `keepPictures`: chats that stay go on showing them.
    'characters.delete': v.object({
        characters: v.pipe(v.array(id), v.minLength(1)),
        keepPictures: v.optional(v.boolean(), true),
    }),
    // Puts the character in these lists and takes it out of the others.
    'characters.listed': v.object({ character: id, lists: v.pipe(v.array(v.picklist(LISTS)), v.minLength(1)) }),
} satisfies ActionSchemas;
