import type * as v from 'valibot';
import { Refused, defineFeature } from '@st/server-ui';
import type { ActionContext, ActionResult, User, ViewContext } from '@st/server-ui';
import { actions, JOBS_VIEW, queries } from './protocol.ts';
import type { Crop, Deleted, Details, HoverCard, Imported, JobsView, Linked, List, PutInPersonas } from './protocol.ts';

type Asked<Type extends keyof typeof actions> = v.InferOutput<(typeof actions)[Type]>;

export type Ports = {
    // To the recycle bin. A reason, with nothing deleted, if one of them or of what is to go along is gone.
    delete(
        user: User,
        session: string,
        asked: Asked<'characters.delete'>,
    ): Promise<Deleted | 'character gone' | 'along gone'>;
    linked(user: User, characters: string[]): Promise<Linked>;
    // As the settings of `tab` say, where they do; null if the character is gone.
    details(user: User, tab: ViewContext | null, character: string): Promise<Details | null>;
    // Null if the character is gone or can't be read.
    card(user: User, tab: ViewContext | null, character: string): Promise<HoverCard | null>;
    putInPersonas(
        user: User,
        character: string,
        swap: boolean | undefined,
    ): Promise<PutInPersonas | 'gone' | { refused: string }>;
    // These are false if the character is gone.
    list(user: User, character: string, lists: List[]): Promise<boolean>;
    favorite(user: User, character: string, favorite: boolean): Promise<boolean>;
    rename(user: User, character: string, name: string, pastMessages: boolean): Promise<boolean>;
    // `image`: a file's path; null for none; left out, only the crop is changed.
    picture(
        user: User,
        character: string,
        to: { image?: string | null; name?: string; crop?: Crop | null },
    ): Promise<boolean | { refused: string }>;
    lorebook(user: User, character: string, lorebook: string | null): Promise<boolean | { refused: string }>;
    lorebooks(user: User, character: string, lorebooks: string[]): Promise<boolean | { refused: string }>;
    globalStyles(user: User, character: string, allowed: boolean): Promise<boolean>;
    // The copy; null if the character is gone.
    duplicate(user: User, character: string): Promise<string | null | { refused: string }>;
    import(
        context: ViewContext,
        file: Upload,
        to: { over: string | undefined; tags: string[] },
    ): Promise<Imported | 'gone' | { refused: string }>;
    jobs: {
        read(user: User): JobsView;
        // Its id.
        download(context: ViewContext, asked: Asked<'characters.download'>): string;
        dismiss(user: User, job: string): void;
    };
};

type Upload = NonNullable<ActionContext['upload']>;

const GONE = 'That character is gone.';
const done = (found: boolean | { refused: string }): ActionResult => {
    if (typeof found === 'object') return { rejected: found.refused };
    return found ? { changed: [] } : { rejected: GONE };
};

export const charactersFeature = (ports: Ports) =>
    defineFeature({
        schemas: actions,
        views: { [JOBS_VIEW]: async ({ user }) => ports.jobs.read(user) },
        querySchemas: queries,
        queries: {
            'characters.linked': ({ user }, { characters }) => ports.linked(user, characters),
            'characters.details': async ({ user, tab }, { character }) => {
                const details = await ports.details(user, tab, character);
                if (details === null) throw new Refused(GONE);
                return details;
            },
            'characters.card': async ({ user, tab }, { character }) => {
                const card = await ports.card(user, tab, character);
                if (card === null) throw new Refused(GONE);
                return card;
            },
        },
        saves: {
            'characters.delete': 'steps',
            'characters.duplicate': 'steps',
            'characters.picture': 'files',
            'characters.putInPersonas': 'steps',
            'characters.import': 'files',
            'characters.download': 'steps',
        },
        actions: {
            'characters.delete': async ({ user, session }, asked) => {
                const deleted = await ports.delete(user, session, asked);
                if (deleted === 'along gone')
                    return { rejected: 'Something that was to go along is gone, so nothing was deleted.' };
                if (deleted === 'character gone')
                    return {
                        rejected:
                            asked.characters.length === 1
                                ? GONE
                                : 'One of these characters is gone, so none was deleted.',
                    };
                return { changed: [], outcome: deleted };
            },
            'characters.listed': async ({ user }, { character, lists }) =>
                done(await ports.list(user, character, lists)),
            'characters.favorite': async ({ user }, { character, favorite }) =>
                done(await ports.favorite(user, character, favorite)),
            'characters.rename': async ({ user }, { character, name, pastMessages }) =>
                done(await ports.rename(user, character, name, pastMessages)),
            'characters.duplicate': async ({ user }, { character }) => {
                const copy = await ports.duplicate(user, character);
                if (copy === null) return { rejected: GONE };
                return typeof copy === 'string'
                    ? { changed: [], outcome: { character: copy } }
                    : { rejected: copy.refused };
            },
            'characters.picture': async ({ user, upload }, { character, crop }) => {
                if (!upload) return { rejected: 'Choose a picture.' };
                return done(await ports.picture(user, character, { image: upload.path, name: upload.name, crop }));
            },
            'characters.removePicture': async ({ user }, { character }) =>
                done(await ports.picture(user, character, { image: null })),
            'characters.crop': async ({ user }, { character, crop }) =>
                done(await ports.picture(user, character, { crop })),
            'characters.lorebook': async ({ user }, { character, lorebook }) =>
                done(await ports.lorebook(user, character, lorebook)),
            'characters.lorebooks': async ({ user }, { character, lorebooks }) =>
                done(await ports.lorebooks(user, character, lorebooks)),
            'characters.globalStyles': async ({ user }, { character, allowed }) =>
                done(await ports.globalStyles(user, character, allowed)),
            'characters.putInPersonas': async ({ user }, { character, swap }) => {
                const put = await ports.putInPersonas(user, character, swap);
                if (put === 'gone') return { rejected: GONE };
                return 'refused' in put ? { rejected: put.refused } : { changed: [], outcome: put };
            },
            'characters.import': async (context, { over, tags }) => {
                if (!context.upload) return { rejected: 'Choose a file to import.' };
                const imported = await ports.import(context, context.upload, { over, tags });
                if (imported === 'gone') return { rejected: GONE };
                return 'refused' in imported
                    ? { rejected: imported.refused }
                    : { changed: [JOBS_VIEW], own: [], outcome: imported };
            },
            'characters.download': async (context, asked) => ({
                changed: [JOBS_VIEW],
                outcome: { job: ports.jobs.download(context, asked) },
            }),
            'characters.dismissJob': async ({ user }, { job }) => {
                ports.jobs.dismiss(user, job);
                return { changed: [JOBS_VIEW] };
            },
        },
    });
