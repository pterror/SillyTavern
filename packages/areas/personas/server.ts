import * as v from 'valibot';
import {
    actions,
    DEFAULT_DEPTH,
    IN_USE_VIEW,
    KNOWN_VIEW,
    OPTION_FIELDS,
    POSITIONS,
    ROLES,
    SORT_ORDERS,
    TILE_SIZE,
    VIEW,
} from './protocol.ts';
import type {
    Backup,
    Crop,
    Fields,
    InUseView,
    KnownView,
    Options,
    Persona,
    PersonasView,
    SortOrder,
} from './protocol.ts';
import { defineArea, sessionState } from '@st/server-ui';
import type { ActionContext, ActionResult, Upload, User, ViewContext } from '@st/server-ui';
import type { NameStyles } from '@st/protocol/name-styles';

// A range of settings levels, broadest first, as the settings area names them.
export type Range = { from: string; to: string };

// A persona as it is kept: its fields, and whatever else an import brought, kept as it came.
export type PersonaRecord = {
    name: string;
    title: string;
    description: string;
    position: number;
    depth: number;
    role: number;
    lorebook: string;
    [field: string]: unknown;
};

// `thing`: the entity its name's look is kept for.
export type StoredPersona = { avatar: string; record: PersonaRecord; thing: string };

export type Image = { url: string; thumbnail: string; crop: Crop | null };

export type Ports = {
    personas(user: User): Promise<StoredPersona[]>;
    // Sets each record given, by its avatar, and deletes the personas named.
    write(
        context: ViewContext,
        change: { set?: { avatar: string; record: PersonaRecord }[]; delete?: string[] },
    ): Promise<void>;
    images: {
        list(user: User): Promise<{ [avatar: string]: Image }>;
        // Saves the upload as the image of `avatar`, else of a new avatar; answers the avatar.
        save(user: User, upload: Upload, avatar: string | null): Promise<string>;
        // Copies the image of `from`, else the default image, to `to`, else to a new avatar; answers the avatar.
        copy(user: User, from: string | null, to: string | null): Promise<string>;
        // Copies the character's image to `to`; false when the character has none.
        fromCharacter(user: User, character: string, to: string): Promise<boolean>;
        remove(user: User, avatar: string): Promise<void>;
        crop(user: User, avatar: string, crop: Crop | null): Promise<boolean>;
    };
    characterName(user: User, character: string): Promise<string | null>;
    // The setting `persona` as the tab resolves it within `range`, else across every level, with the level stating it.
    inUse: {
        read(context: ViewContext, range: Range | null): Promise<{ avatar: string | null; level: string | null }>;
        // States it where the settings panels write a setting in `range`; undefined takes it back. Answers why nothing
        // was written, or null.
        write(context: ViewContext, range: Range, avatar: string | undefined): Promise<string | null>;
    };
    // The `personas.<field>` settings, held and resolved as every other setting is.
    options: {
        // As the tab resolves them within `range`.
        read(context: ViewContext, range: Range): Promise<StoredOptions>;
        // States each field where the settings panels write a setting in `range`; an undefined field is taken back.
        // Answers why nothing was written, or null.
        write(context: ViewContext, range: Range, change: StoredOptions): Promise<string | null>;
    };
    // Each text with its name macros filled in as the tab reads them, `{{user}}` being its persona.
    filledNames(context: ViewContext, texts: { persona: string; text: string }[]): Promise<string[]>;
    // The user's name, for a persona in use that has none.
    username(user: User): Promise<string | null>;
    // The tab's range of settings levels, which its level slider states.
    range(context: ViewContext): Promise<Range>;
    nameStylesOf(context: ViewContext, view: string, things: string[]): Promise<NameStyles>;
};

export type StoredOptions = { sortOrder?: unknown; tileSize?: unknown };

export { OPTION_FIELDS };
OPTION_FIELDS satisfies readonly (keyof StoredOptions)[];

const USER_RANGE: Range = { from: 'default', to: 'user' };

// `open`: the persona the page shows, by its avatar; null: the one in use.
const viewState = v.object({ open: v.optional(v.nullable(v.string()), null) });

function optionsOf(stored: StoredOptions): Options {
    return {
        sortOrder: (SORT_ORDERS as readonly unknown[]).includes(stored.sortOrder)
            ? (stored.sortOrder as SortOrder)
            : 'az',
        tileSize:
            typeof stored.tileSize === 'number' && Number.isFinite(stored.tileSize)
                ? Math.min(TILE_SIZE.max, Math.max(TILE_SIZE.min, Math.round(stored.tileSize)))
                : null,
    };
}

// What `fields` states, over `record`.
const withFields = <T extends object>(record: T, fields: object): T => ({
    ...record,
    ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)),
});

export const recordOf = (name: string, fields: Fields = {}): PersonaRecord =>
    withFields(
        {
            name,
            title: '',
            description: '',
            position: POSITIONS.inPrompt,
            depth: DEFAULT_DEPTH,
            role: ROLES.system,
            lorebook: '',
        },
        fields,
    );

const text = (value: unknown, fallback = '') => (typeof value === 'string' ? value : fallback);
const number = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;

// A persona of a backup: upstream keeps a record's name apart from its other fields.
const backupRecord = (name: string, described: unknown): PersonaRecord => {
    const d = (typeof described === 'object' && described !== null ? described : {}) as { [field: string]: unknown };
    return recordOf(name, {
        title: text(d['title']),
        description: text(d['description']),
        position: number(d['position'], POSITIONS.inPrompt) as Fields['position'] & number,
        depth: number(d['depth'], DEFAULT_DEPTH),
        role: number(d['role'], ROLES.system) as Fields['role'] & number,
        lorebook: text(d['lorebook']),
    });
};

const sorted = (personas: StoredPersona[], sortOrder: SortOrder) =>
    [...personas].sort((a, b) => {
        const order = a.record.name.localeCompare(b.record.name, undefined, { sensitivity: 'base' });
        return sortOrder === 'az' ? order : -order;
    });

export function personasArea(ports: Ports) {
    const shown = sessionState('personas', viewState);
    const stateOf = (session: string) => shown.get(session) ?? { open: null };

    const read = async (context: ViewContext): Promise<PersonasView> => {
        const range = await ports.range(context);
        const [personas, images, inUse, stored] = await Promise.all([
            ports.personas(context.user),
            ports.images.list(context.user),
            ports.inUse.read(context, range),
            ports.options.read(context, range),
        ]);
        const { open } = stateOf(context.session);
        const options = optionsOf(stored);
        const ordered = sorted(personas, options.sortOrder);
        const previews = await ports.filledNames(
            context,
            ordered.map(({ avatar, record }) => ({ persona: avatar, text: record.description })),
        );
        const list: Persona[] = ordered.map(({ avatar, record, thing }, i) => ({
            avatar,
            name: { thing, text: record.name, labelKind: 'name' },
            title: record.title,
            description: record.description,
            preview: previews[i] ?? record.description,
            position: record.position,
            depth: record.depth,
            role: record.role,
            lorebook: record.lorebook,
            image: images[avatar]?.url ?? '',
            thumbnail: images[avatar]?.thumbnail ?? '',
            crop: images[avatar]?.crop ?? null,
        }));
        const has = (avatar: string | null) => avatar !== null && personas.some((p) => p.avatar === avatar);
        return {
            personas: list,
            open: has(open) ? open : has(inUse.avatar) ? inUse.avatar : null,
            inUse: {
                avatar: inUse.avatar,
                missing: inUse.avatar !== null && !personas.some((p) => p.avatar === inUse.avatar),
                level: inUse.level,
                atTop: inUse.level === range.to,
            },
            options,
            chat: context.chat !== null,
            nameStyles: await ports.nameStylesOf(
                context,
                VIEW,
                personas.map((p) => p.thing),
            ),
        };
    };

    const readInUse = async (context: ViewContext): Promise<InUseView> => {
        const [{ avatar }, personas] = await Promise.all([
            ports.inUse.read(context, null),
            ports.personas(context.user),
        ]);
        const persona = personas.find((p) => p.avatar === avatar);
        return { avatar, name: persona ? persona.record.name : await ports.username(context.user) };
    };

    const readKnown = async ({ user }: ViewContext): Promise<KnownView> => ({
        avatars: (await ports.personas(user)).map((p) => p.avatar),
    });

    const changed: ActionResult = { changed: [VIEW, IN_USE_VIEW, KNOWN_VIEW] };
    const missing: ActionResult = { rejected: 'That persona is gone.' };

    const find = async (user: User, avatar: string) =>
        (await ports.personas(user)).find((p) => p.avatar === avatar) ?? null;

    // Writes at the top of the tab's range, as a setting's edit is.
    const atTop = async (
        context: ActionContext,
        write: (range: Range) => Promise<string | null>,
        done: ActionResult,
    ): Promise<ActionResult> => {
        const range = await ports.range(context);
        if (range.to === 'default') return { rejected: 'Defaults can’t be changed.' };
        const refused = await write(range);
        return refused === null ? done : { rejected: refused };
    };
    const state = (context: ActionContext, avatar: string | undefined) =>
        atTop(context, (range) => ports.inUse.write(context, range, avatar), changed);

    const set = async (context: ActionContext, avatar: string, record: PersonaRecord) => {
        await ports.write(context, { set: [{ avatar, record }] });
        return changed;
    };
    // A persona made: the page shows it.
    const made = async (context: ActionContext, avatar: string, record: PersonaRecord) => {
        await ports.write(context, { set: [{ avatar, record }] });
        shown.set(context.session, { ...stateOf(context.session), open: avatar });
        return changed;
    };

    const area = defineArea({
        schemas: actions,
        views: { [VIEW]: read, [IN_USE_VIEW]: readInUse, [KNOWN_VIEW]: readKnown },
        followChat: [VIEW, IN_USE_VIEW],
        state: shown,
        actions: {
            'personas.use': async (context, { avatar }) =>
                (await find(context.user, avatar)) ? state(context, avatar) : missing,
            'personas.unset': async (context) => state(context, undefined),
            'personas.create': async (context, { name, title }) =>
                made(context, await ports.images.copy(context.user, null, null), recordOf(name, { title })),
            'personas.name': async (context, { avatar, name }) => {
                if (!(await ports.images.list(context.user))[avatar]) return { rejected: 'That image is gone.' };
                const found = await find(context.user, avatar);
                return set(context, avatar, found ? { ...found.record, name } : recordOf(name));
            },
            'personas.upload': async (context, payload) => {
                if (!context.upload) return { rejected: 'Choose a file.' };
                if (!context.upload.type.startsWith('image/'))
                    return { rejected: 'A persona’s image must be an image.' };
                if ('avatar' in payload) {
                    if (!(await find(context.user, payload.avatar))) return missing;
                    await ports.images.save(context.user, context.upload, payload.avatar);
                    return changed;
                }
                const avatar = await ports.images.save(context.user, context.upload, null);
                return made(context, avatar, recordOf(payload.name, { description: payload.description }));
            },
            'personas.edit': async (context, { avatar, fields }) => {
                const found = await find(context.user, avatar);
                if (!found) return missing;
                return set(context, avatar, withFields(found.record, fields));
            },
            'personas.duplicate': async (context, { avatar }) => {
                const found = await find(context.user, avatar);
                if (!found) return missing;
                return made(context, await ports.images.copy(context.user, avatar, null), { ...found.record });
            },
            'personas.delete': async (context, { avatar }) => {
                if (!(await find(context.user, avatar))) return missing;
                await ports.write(context, { delete: [avatar] });
                await ports.images.remove(context.user, avatar);
                return changed;
            },
            'personas.crop': async (context, { avatar, crop }) =>
                (await ports.images.crop(context.user, avatar, crop)) ? changed : missing,
            'personas.view': async ({ session }, { open }) => {
                shown.set(session, { open });
                return { changed: [VIEW] };
            },
            'personas.options': async (context, change) => {
                const stated: StoredOptions = {
                    ...(change.sortOrder === undefined ? {} : { sortOrder: change.sortOrder }),
                    ...(change.tileSize === undefined ? {} : { tileSize: change.tileSize ?? undefined }),
                };
                return atTop(context, (range) => ports.options.write(context, range, stated), { changed: [VIEW] });
            },
            'personas.fromCharacter': async (context, { character, description }) => {
                const name = await ports.characterName(context.user, character);
                if (name === null) return { rejected: 'That character is gone.' };
                const avatar = `${name} (Persona).png`;
                if (!(await ports.images.fromCharacter(context.user, character, avatar)))
                    return { rejected: 'That character has no image.' };
                const found = await find(context.user, avatar);
                return set(context, avatar, { ...found?.record, ...recordOf(name, { description }) });
            },
            'personas.backup': async (context) => {
                const [personas, inUse] = await Promise.all([
                    ports.personas(context.user),
                    ports.inUse.read(context, USER_RANGE),
                ]);
                const backup = {
                    personas: Object.fromEntries(personas.map((p) => [p.avatar, p.record.name])),
                    persona_descriptions: Object.fromEntries(
                        personas.map(({ avatar, record: { name: _name, ...rest } }) => [
                            avatar,
                            { ...rest, connections: [] },
                        ]),
                    ),
                    default_persona: inUse.avatar,
                };
                const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
                const outcome: Backup = { fileName: `personas_${day}.json`, json: JSON.stringify(backup, null, 2) };
                return { changed: [], outcome };
            },
            'personas.restore': async (context, { backup }) => {
                const parsed = v.safeParse(
                    v.object({
                        personas: v.record(v.string(), v.string()),
                        persona_descriptions: v.optional(v.record(v.string(), v.unknown()), {}),
                        default_persona: v.optional(v.nullable(v.string()), null),
                    }),
                    backup,
                );
                if (!parsed.success) return { rejected: 'That isn’t a backup of personas.' };
                const { personas, persona_descriptions, default_persona } = parsed.output;
                const [had, images] = await Promise.all([
                    ports.personas(context.user),
                    ports.images.list(context.user),
                ]);
                const skipped: string[] = [];
                const taken: { avatar: string; record: PersonaRecord }[] = [];
                for (const [avatar, name] of Object.entries(personas)) {
                    if (had.some((p) => p.avatar === avatar)) {
                        skipped.push(name);
                        continue;
                    }
                    if (!images[avatar]) await ports.images.copy(context.user, null, avatar);
                    taken.push({ avatar, record: backupRecord(name, persona_descriptions[avatar]) });
                }
                if (taken.length > 0) await ports.write(context, { set: taken });
                const known = [...had.map((p) => p.avatar), ...taken.map((t) => t.avatar)];
                if (default_persona !== null && known.includes(default_persona)) {
                    const refused = await ports.inUse.write(context, USER_RANGE, default_persona);
                    if (refused !== null) return { rejected: refused };
                }
                return { ...changed, outcome: { skipped } };
            },
        },
    });

    return { area };
}
