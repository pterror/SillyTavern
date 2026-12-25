import type * as v from 'valibot';
import { actions, queries } from './protocol.ts';
import type { Deleted, Linked, List } from './protocol.ts';
import { defineFeature } from '@st/server-ui';
import type { ActionResult, User } from '@st/server-ui';

type Asked = v.InferOutput<(typeof actions)['characters.delete']>;

export type Ports = {
    // To the recycle bin. A reason, with nothing deleted, if one of them or of what is to go along is gone.
    delete(user: User, session: string, asked: Asked): Promise<Deleted | 'character gone' | 'along gone'>;
    linked(user: User, characters: string[]): Promise<Linked>;
    // False if the character is gone.
    list(user: User, character: string, lists: List[]): Promise<boolean>;
};

const done = (found: boolean, gone: string): ActionResult => (found ? { changed: [] } : { rejected: gone });

export const charactersFeature = (ports: Ports) =>
    defineFeature({
        schemas: actions,
        views: {},
        querySchemas: queries,
        queries: { 'characters.linked': ({ user }, { characters }) => ports.linked(user, characters) },
        saves: { 'characters.delete': 'steps' },
        actions: {
            'characters.delete': async ({ user, session }, asked) => {
                const deleted = await ports.delete(user, session, asked);
                if (deleted === 'along gone')
                    return { rejected: 'Something that was to go along is gone, so nothing was deleted.' };
                if (deleted === 'character gone')
                    return {
                        rejected:
                            asked.characters.length === 1
                                ? 'That character is gone.'
                                : 'One of these characters is gone, so none was deleted.',
                    };
                return { changed: [], outcome: deleted };
            },
            'characters.listed': async ({ user }, { character, lists }) =>
                done(await ports.list(user, character, lists), 'That character is gone.'),
        },
    });
