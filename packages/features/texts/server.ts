import { randomUUID } from 'node:crypto';
import { defineFeature } from '@st/server-ui';
import type { ViewContext } from '@st/server-ui';
import { RECOVERIES_VIEW } from '@st/protocol';
import type { NameScope, NameValues } from '@st/protocol/voice';
import { NAMES_VIEW, PRESETS_VIEW, actions } from './protocol.ts';
import type { PresetsView, TokenCount } from './protocol.ts';

/** The scope of the tab itself. */
const HERE: NameScope = { speaker: null, persona: null, user: null };

/** The last extension of a file's name, with its dot. */
const extensionOf = (name: string): string => /\.[a-z0-9]+$/i.exec(name)?.[0] ?? '';

export type TextsPorts = {
    /** What the names stand for in `scope`, null: as `HERE`. */
    names: (context: ViewContext, scope: NameScope) => Promise<NameValues>;
    /** Null without a connection to count for. */
    count: (context: ViewContext, text: string) => Promise<TokenCount | null>;
    /** `RECOVERIES_VIEW` */
    recoveries: () => number;
    /** Moves an uploaded file to the user's files, as `name`. Resolves to its address. */
    keepImage: (context: ViewContext, path: string, name: string) => Promise<string>;
    /** Throws where what is stored can't be read. */
    presets: {
        read: (context: ViewContext) => Promise<PresetsView>;
        write: (context: ViewContext, presets: PresetsView) => Promise<void>;
    };
};

export function textsFeature(ports: TextsPorts) {
    /** Changes are one after the other: each reads what the one before wrote. */
    let changing: Promise<unknown> = Promise.resolve();
    const change = (context: ViewContext, make: (presets: PresetsView) => PresetsView) => {
        const changed = changing
            .catch(() => undefined)
            .then(async () => {
                await ports.presets.write(context, make(await ports.presets.read(context)));
                return { changed: [PRESETS_VIEW] };
            });
        changing = changed;
        return changed;
    };

    return defineFeature({
        schemas: actions,
        saves: {
            'texts.image': 'files',
            'texts.savePreset': 'files',
            'texts.deletePreset': 'files',
            'texts.saveList': 'files',
            'texts.deleteList': 'files',
        },
        views: {
            [NAMES_VIEW]: (context) => ports.names(context, HERE),
            [PRESETS_VIEW]: (context) => ports.presets.read(context),
            [RECOVERIES_VIEW]: async () => ports.recoveries(),
        },
        followChat: [NAMES_VIEW],
        actions: {
            'texts.namesOf': async (context, scope) => ({
                changed: [],
                outcome: await ports.names(context, scope as NameScope),
            }),
            'texts.count': async (context, { text }) => ({ changed: [], outcome: await ports.count(context, text) }),
            'texts.image': async (context) => {
                const { upload } = context;
                if (upload === null) return { rejected: 'No image came with this.' };
                const name = `${randomUUID()}${extensionOf(upload.name)}`;
                return { changed: [], outcome: await ports.keepImage(context, upload.path, name) };
            },
            'texts.savePreset': async (context, { name, find, flags, replace }) => {
                try {
                    new RegExp(find, flags);
                } catch (error) {
                    return { rejected: `The search isn’t a valid regular expression: ${(error as Error).message}` };
                }
                const preset = { id: randomUUID(), name, find, flags, replace };
                return change(context, ({ presets, lists }) => ({ presets: [...presets, preset], lists }));
            },
            'texts.deletePreset': (context, { id }) =>
                change(context, ({ presets, lists }) => ({
                    presets: presets.filter((each) => each.id !== id),
                    lists: lists.map((list) => ({
                        ...list,
                        presetIds: list.presetIds.filter((each) => each !== id),
                    })),
                })),
            'texts.saveList': (context, { name, presetIds }) =>
                change(context, ({ presets, lists }) => ({
                    presets,
                    lists: [...lists, { id: randomUUID(), name, presetIds }],
                })),
            'texts.deleteList': (context, { id }) =>
                change(context, ({ presets, lists }) => ({ presets, lists: lists.filter((each) => each.id !== id) })),
        },
    });
}
