import { actions, IN_USE_VIEW, OPENED_VIEW, queries, VIEW } from './protocol.ts';
import type {
    Backup,
    InUseView,
    Made,
    OpenedView,
    Persona,
    PersonasView,
    Position,
    Restored,
    Role,
    SortOrder,
    Tokens,
} from './protocol.ts';
import { defineFeature, Refused, sessionState } from '@st/server-ui';
import type { ActionContext, ActionResult, Upload, User, ViewContext } from '@st/server-ui';

// Settings level range, broadest first, using the settings feature's level names.
export type Range = { from: string; to: string };

// What is written on a character's card.
export type CardChange = { name?: string | undefined; title?: string | undefined; description?: string | undefined };
// What a character states about where its description goes.
export type Place = { position?: Position | undefined; depth?: number | undefined; role?: Role | undefined };

export type Ports = {
    // Whom the user plays in the tab, with the level that says so (`FROM_MESSAGE`: none does, a message of theirs does).
    // With `range`, only what the `persona` setting is there.
    inUse: {
        read(context: ViewContext, range: Range | null): Promise<{ character: string | null; level: string | null }>;
        // Writes where the settings panels would write within `range`; undefined unsets. Returns a refusal reason, or
        // null on success.
        write(context: ViewContext, range: Range, character: string | undefined): Promise<string | null>;
        // Has the user play `character` from here on: written like `write`, and in the open chat too where that alone
        // wouldn't change whom they play there. Undefined: takes back what is stated.
        play(context: ViewContext, range: Range, character: string | undefined): Promise<string | null>;
    };
    // Name of a character in the library, whichever list it is in; null if it is gone.
    nameOf(user: User, character: string): Promise<string | null>;
    // False if the character is gone.
    change(context: ActionContext, character: string, change: CardChange): Promise<boolean>;
    // Returns a refusal reason, or null on success.
    place(context: ActionContext, character: string, place: Place): Promise<string | null>;
    // Makes a character in the Personas list; returns its id. None is made if the picture can't be read.
    make(user: User, name: string, picture: Upload | null): Promise<string | { refused: string }>;
    // Tokens of the character's description; null if it is gone.
    tokens(user: User, tab: ViewContext | null, character: string): Promise<number | null>;
    // The Personas list, A to Z.
    list(user: User): Promise<Persona[]>;
    // The `persona/sort_order` setting as resolved for the tab.
    sortOrder(context: ViewContext): Promise<SortOrder>;
    // Name of a user who plays nobody.
    username(user: User): Promise<string | null>;
    // The tab's settings level range, as set by its level slider.
    range(context: ViewContext): Promise<Range>;
    // The characters of the Personas list as upstream's backup has personas; `played` is the one it names as default.
    backup(user: User, played: string | null): Promise<object>;
    // Makes a character in the Personas list of each persona whose image file no persona has. `played`: the character
    // the backup's default persona is. Null if `backup` isn't one.
    restore(user: User, backup: unknown): Promise<(Restored & { played: string | null }) | null>;
};

const USER_RANGE: Range = { from: 'default', to: 'user' };
const GONE = { rejected: 'That character is gone.' };

export function personasFeature(ports: Ports) {
    const readInUse = async (context: ViewContext): Promise<InUseView> => {
        const [{ character, level }, range] = await Promise.all([
            ports.inUse.read(context, null),
            ports.range(context),
        ]);
        const name = character === null ? null : await ports.nameOf(context.user, character);
        return {
            character,
            name: name ?? (await ports.username(context.user)),
            missing: character !== null && name === null,
            level,
            atTop: level === range.to,
        };
    };

    const readList = async (context: ViewContext): Promise<PersonasView> => {
        const [personas, sortOrder] = await Promise.all([ports.list(context.user), ports.sortOrder(context)]);
        return { personas: sortOrder === 'za' ? personas.toReversed() : personas, sortOrder };
    };

    const opened = sessionState('personas', actions['personas.open']);
    const readOpened = async ({ session }: ViewContext): Promise<OpenedView> => ({
        character: opened.get(session)?.character ?? null,
    });

    const changed: ActionResult = { changed: [IN_USE_VIEW] };

    // Writes at the top of the tab's range, like a setting edit.
    const state = async (context: ActionContext, character: string | undefined): Promise<ActionResult> => {
        const range = await ports.range(context);
        if (range.to === 'default') return { rejected: 'Defaults can’t be changed.' };
        const refused = await ports.inUse.play(context, range, character);
        return refused === null ? changed : { rejected: refused };
    };

    const feature = defineFeature({
        schemas: actions,
        saves: {
            'personas.create': 'files',
            'personas.change': 'steps',
            'personas.nameUser': 'steps',
            'personas.restore': 'files',
        },
        querySchemas: queries,
        queries: {
            'personas.tokens': async ({ user, tab }, { character }): Promise<Tokens> => {
                const count = await ports.tokens(user, tab, character);
                if (count === null) throw new Refused(GONE.rejected);
                return { count };
            },
        },
        views: { [IN_USE_VIEW]: readInUse, [VIEW]: readList, [OPENED_VIEW]: readOpened },
        state: opened,
        followChat: [IN_USE_VIEW],
        actions: {
            'personas.open': async ({ session }, asked) => {
                opened.set(session, asked);
                return { changed: [OPENED_VIEW], opensViews: [OPENED_VIEW] };
            },
            'personas.create': async ({ user, upload }, { name }) => {
                const made = await ports.make(user, name, upload);
                if (typeof made !== 'string') return { rejected: made.refused };
                return { changed: [VIEW], outcome: { character: made } satisfies Made };
            },
            'personas.use': async (context, { character }) =>
                (await ports.nameOf(context.user, character)) === null ? GONE : state(context, character),
            'personas.unset': async (context) => state(context, undefined),
            'personas.change': async (context, { character, position, depth, role, ...card }) => {
                if ((await ports.nameOf(context.user, character)) === null) return GONE;
                if (Object.keys(card).length > 0 && !(await ports.change(context, character, card))) return GONE;
                const isPlaced = position !== undefined || depth !== undefined || role !== undefined;
                const refused = isPlaced ? await ports.place(context, character, { position, depth, role }) : null;
                return refused === null ? { changed: [VIEW] } : { rejected: refused };
            },
            'personas.nameUser': async (context, { name }) => {
                const { character, missing } = await readInUse(context);
                if (character !== null && !missing)
                    return (await ports.change(context, character, { name })) ? changed : GONE;
                const made = await ports.make(context.user, name, null);
                return typeof made === 'string' ? state(context, made) : { rejected: made.refused };
            },
            'personas.backup': async (context) => {
                const played = await ports.inUse.read(context, USER_RANGE);
                const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
                const outcome: Backup = {
                    fileName: `personas_${day}.json`,
                    json: JSON.stringify(await ports.backup(context.user, played.character), null, 2),
                };
                return { changed: [], outcome };
            },
            'personas.restore': async (context, { backup }) => {
                const restored = await ports.restore(context.user, backup);
                if (restored === null) return { rejected: 'That isn’t a backup of personas.' };
                const { played, ...outcome } = restored;
                if (played !== null) {
                    const refused = await ports.inUse.write(context, USER_RANGE, played);
                    if (refused !== null) return { rejected: refused };
                }
                return { ...changed, outcome };
            },
        },
    });

    return { feature };
}
