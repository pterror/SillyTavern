import { actions } from './protocol.ts';
import type { List } from './protocol.ts';
import { defineFeature } from '@st/server-ui';
import type { ActionResult, User } from '@st/server-ui';

export type Ports = {
    // To the recycle bin, with the chats only they are in. False, with nothing deleted, if one of them is gone.
    delete(user: User, session: string, characters: string[], keepPictures: boolean): Promise<boolean>;
    // False if the character is gone.
    list(user: User, character: string, lists: List[]): Promise<boolean>;
};

const done = (found: boolean, gone: string): ActionResult => (found ? { changed: [] } : { rejected: gone });

export const charactersFeature = (ports: Ports) =>
    defineFeature({
        schemas: actions,
        views: {},
        actions: {
            'characters.delete': async ({ user, session }, { characters, keepPictures }) =>
                done(
                    await ports.delete(user, session, characters, keepPictures),
                    characters.length === 1
                        ? 'That character is gone.'
                        : 'One of these characters is gone, so none was deleted.',
                ),
            'characters.listed': async ({ user }, { character, lists }) =>
                done(await ports.list(user, character, lists), 'That character is gone.'),
        },
    });
