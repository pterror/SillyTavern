import { createHash, randomUUID } from 'node:crypto';
import * as v from 'valibot';
import { defineFeature, sessionState } from '@st/server-ui';
import type { ActionContext, ActionResult, Upload, User, ViewContext } from '@st/server-ui';
import { NAME_STYLE_STATES, MARK_STATES, NO_NAME_STYLE_ID } from '@st/protocol/name-styles';
import type {
    NameStyles,
    NameStyleState,
    MarkLayer,
    MarkState,
    Named,
    ResolvedNameStyle,
} from '@st/protocol/name-styles';
import type { Data } from '@st/protocol/text';
import {
    APP_FONTS,
    FONT_FORMATS,
    MAX_USES,
    declarationsOfCss,
    fontFamily,
    fontUrl,
    isNoNameStyle,
    isRejection,
    storedImageUrl,
    markColor,
    pictureCrop,
    resolveLevels,
    resolveMark,
    sanitizeDeclaration,
    storedNameStyle,
    storedMark,
} from './name-style.ts';
import type { FontsAllowed, Picture, Rejection, StoredNameStyle, StoredMark } from './name-style.ts';
import { RENDERED_VIEW, NAME_STYLE_VIEW, SHARED_NAME_STYLES_PER_RESOLUTION, THEME_VIEW, actions } from './protocol.ts';
import type {
    FontItem,
    Level,
    LevelItem,
    NameStyleView,
    MarkView,
    Placed,
    Placement,
    SharedNameStyleItem,
    SharedNameStyleRef,
    EffectiveDeclaration,
    ThingKind,
    ThemeView,
    UsedNameStyle,
} from './protocol.ts';

export type Who = { user: User; session: string };

// `world`: an entry's world, or the world's own id for a world; null if none. `binned`: it is in the recycle bin, where
// it still gives its style to its name in what it wrote.
export type ThingRecord = { kind: ThingKind; world: string | null; nameStyle: unknown; binned?: boolean };

export type SharedRecord = SharedNameStyleRef & { name: string; nameStyle: unknown };

export type NameStyleWriteStatus = 'ok' | 'missing' | { rejected: string };

export type Described = { named: Named; picture: string | null };

export type Ports = {
    readThings(user: User, things: string[]): Promise<(ThingRecord | null)[]>;
    // The thing's drawn name and its own picture URL, if any.
    describe(user: User, thing: string, kind: ThingKind): Promise<Described | null>;
    // Stores an image content-addressed; returns its id.
    storeImage(who: Who, file: Upload): Promise<{ id: string } | { rejected: string }>;
    // Stored theme style and trigger mark, in one read.
    readTheme(user: User): Promise<{ nameStyle: unknown; mark: unknown }>;
    // Looks up each id in `world`'s shared styles (if given), then the user's.
    readShared(user: User, world: string | null, ids: string[]): Promise<(SharedRecord | null)[]>;
    listShared(user: User, world: string | null): Promise<(SharedNameStyleRef & { name: string })[]>;
    worldFonts(user: User, world: string): Promise<{ id: string; name: string }[]>;
    // `edit` receives the level's stored style at write time, serialized per level; returning an empty style clears it.
    editNameStyle(
        who: Who,
        level: Level,
        edit: (current: unknown) => StoredNameStyle | { rejected: string },
    ): Promise<NameStyleWriteStatus>;
    // Like editNameStyle, for the trigger mark; an empty mark clears it.
    editMark(who: Who, edit: (current: unknown) => StoredMark | { rejected: string }): Promise<NameStyleWriteStatus>;
    makeShared(who: Who, ref: SharedNameStyleRef, name: string): Promise<NameStyleWriteStatus>;
    renameShared(who: Who, ref: SharedNameStyleRef, name: string): Promise<NameStyleWriteStatus>;
    deleteShared(who: Who, ref: SharedNameStyleRef): Promise<NameStyleWriteStatus>;
    moveShared(who: Who, ref: SharedNameStyleRef, to: string | null): Promise<NameStyleWriteStatus>;
    uploadFont(
        who: Who,
        world: string,
        file: Upload,
        name: string,
    ): Promise<{ id: string } | 'missing' | { rejected: string }>;
};

const NOT_FOUND = 'Not found.';
const NOT_AVAILABLE = 'That shared look isn’t available here.';
const NO_UPLOAD = 'Choose a font file.';
const NO_PICTURE = 'Choose an image.';
const NOT_IN_CHAIN = 'That look isn’t applied to this name.';
const TOO_MANY_USES = `Up to ${MAX_USES} shared looks.`;
const BAD_CROP = 'The crop must cover at least 5% of each side.';

// Applies `change` to a state's layer as a property -> value map, ordered by last set.
function withLayer(
    nameStyle: StoredNameStyle,
    state: NameStyleState,
    change: (layer: Map<string, string>) => void,
): StoredNameStyle {
    const layer = new Map((nameStyle[state] ?? []).map((d) => [d.property, d.value]));
    change(layer);
    const next: StoredNameStyle = { ...nameStyle };
    delete next[state];
    if (layer.size > 0) next[state] = [...layer].map(([property, value]) => ({ property, value }));
    return next;
}

type Leveled = { item: LevelItem; nameStyle: StoredNameStyle };

const styleId = (nameStyle: ResolvedNameStyle): string =>
    createHash('sha256').update(JSON.stringify(nameStyle)).digest('hex').slice(0, 16);

const nameStyleOf = (raw: unknown): StoredNameStyle => storedNameStyle(raw, 'any').nameStyle ?? {};

type Theme = { nameStyle: unknown; mark: unknown };

const markViewOf = (theme: Theme): MarkView => {
    const stored = storedMark(theme.mark);
    return { stored, effectiveMark: resolveMark(stored) };
};

const appFonts = (): FontItem[] =>
    Object.entries(APP_FONTS).map(([id, name]) => ({
        id,
        name: name as Data,
        uploaded: false,
        family: name,
        face: null,
    }));

const uploadedFont = ({ id, name }: { id: string; name: string }): FontItem => ({
    id,
    name: name as Data,
    uploaded: true,
    family: fontFamily(id),
    face: {
        family: fontFamily(id),
        url: fontUrl(id),
        format: FONT_FORMATS[id.slice(id.lastIndexOf('.') + 1)] ?? 'woff2',
    },
});

const sharedItems = (listed: (SharedNameStyleRef & { name: string })[]): SharedNameStyleItem[] =>
    listed.map((each) => ({ ...each, name: each.name as Data }));

const levelKey = (level: Level): string =>
    'theme' in level ? 'theme' : 'thing' in level ? `thing:${level.thing}` : `shared:${level.shared.id}`;

// Each state is its layer over the states below it; within a layer the most specific level wins.
export function effectiveOf(nameStyles: StoredNameStyle[]): Record<NameStyleState, EffectiveDeclaration[]> {
    const out = {} as Record<NameStyleState, EffectiveDeclaration[]>;
    NAME_STYLE_STATES.forEach((state, at) => {
        const merged = new Map<string, EffectiveDeclaration>();
        for (const layer of NAME_STYLE_STATES.slice(0, at + 1)) {
            nameStyles.forEach((nameStyle, level) => {
                for (const d of nameStyle[layer] ?? []) {
                    merged.delete(d.property);
                    merged.set(d.property, { ...d, state: layer, level });
                }
            });
        }
        out[state] = [...merged.values()];
    });
    return out;
}

export function placementOf(nameStyles: StoredNameStyle[]): Placement {
    let before: Placed<boolean> | null = null;
    let after: Placed<boolean> | null = null;
    let note: Placed<Data> | null = null;
    nameStyles.forEach((nameStyle, level) => {
        if (nameStyle.picture?.before !== undefined) before = { value: nameStyle.picture.before, level };
        if (nameStyle.picture?.after !== undefined) after = { value: nameStyle.picture.after, level };
        if (nameStyle.note !== undefined) note = { value: nameStyle.note as Data, level };
    });
    return { before, after, note };
}

// `renderedChanged`: the things some session of `user` draws changed, so its RENDERED_VIEW must be reread; renderedBy is
// outside the store, so no store change marks it.
export function nameStylesFeature(ports: Ports, { renderedChanged }: { renderedChanged: (user: User) => void }) {
    // Thing whose style the tab has open.
    const open = sessionState('nameStyles', v.pipe(v.string(), v.minLength(1)));
    const renderedBy = new Map<string, Map<string, string[]>>();
    // By user handle, the things sent with a look since the server started.
    const styledBefore = new Map<string, Set<string>>();
    const who = (context: ActionContext): Who => ({ user: context.user, session: context.session });

    async function resolve(user: User, things: string[], givenTheme?: Theme): Promise<Map<string, ResolvedNameStyle>> {
        const unique = [...new Set(things)];
        const out = new Map<string, ResolvedNameStyle>();
        if (unique.length === 0) return out;
        const records = new Map<string, ThingRecord | null>();
        (await ports.readThings(user, unique)).forEach((r, i) => records.set(unique[i] as string, r));
        const worlds = [
            ...new Set([...records.values()].flatMap((r) => (r && r.world !== null ? [r.world] : []))),
        ].filter((w) => !records.has(w));
        if (worlds.length > 0)
            (await ports.readThings(user, worlds)).forEach((r, i) => records.set(worlds[i] as string, r));
        const theme = nameStyleOf((givenTheme ?? (await ports.readTheme(user))).nameStyle);
        const nameStyles = new Map<string, StoredNameStyle>();
        for (const [thing, r] of records) if (r) nameStyles.set(thing, nameStyleOf(r.nameStyle));
        const sharedNameStyleIds = new Map<string | null, Set<string>>();
        let budget = SHARED_NAME_STYLES_PER_RESOLUTION;
        const want = (world: string | null, ids: string[] | undefined) => {
            for (const id of ids ?? []) {
                const set = sharedNameStyleIds.get(world) ?? new Set<string>();
                if (set.has(id) || budget === 0) continue;
                budget--;
                set.add(id);
                sharedNameStyleIds.set(world, set);
            }
        };
        for (const thing of unique) {
            const r = records.get(thing);
            if (!r) continue;
            if (r.world !== null && r.world !== thing) want(r.world, nameStyles.get(r.world)?.uses);
            want(r.world, nameStyles.get(thing)?.uses);
        }
        const shared = new Map<string, StoredNameStyle>();
        const key = (world: string | null, id: string) => `${world ?? ''}/${id}`;
        for (const [world, ids] of sharedNameStyleIds) {
            const list = [...ids];
            (await ports.readShared(user, world, list)).forEach((s, i) => {
                if (s) shared.set(key(world, list[i] as string), nameStyleOf(s.nameStyle));
            });
        }
        const levelsOf = (world: string | null, nameStyle: StoredNameStyle | undefined): StoredNameStyle[] => [
            ...(nameStyle?.uses ?? []).flatMap((id) => {
                const found = shared.get(key(world, id));
                return found ? [found] : [];
            }),
            ...(nameStyle ? [nameStyle] : []),
        ];
        for (const thing of unique) {
            const r = records.get(thing);
            const own = levelsOf(r?.world ?? null, nameStyles.get(thing));
            const world = r && r.world !== null && r.world !== thing ? levelsOf(r.world, nameStyles.get(r.world)) : [];
            out.set(thing, resolveLevels([theme, ...world, ...own]));
        }
        return out;
    }

    async function nameStylesFor(user: User, things: string[], theme?: Theme): Promise<NameStyles> {
        const nameStyles: NameStyles = { styles: {}, things: {} };
        const styled = styledBefore.get(user.handle) ?? new Set<string>();
        styledBefore.set(user.handle, styled);
        for (const [thing, nameStyle] of await resolve(user, things, theme)) {
            const isPlain = isNoNameStyle(nameStyle);
            if (!isPlain) styled.add(thing);
            else if (!styled.has(thing)) continue;
            const id = isPlain ? NO_NAME_STYLE_ID : styleId(nameStyle);
            nameStyles.styles[id] = nameStyle;
            nameStyles.things[thing] = id;
        }
        return nameStyles;
    }

    async function nameStylesOf(
        context: ViewContext,
        view: string,
        things: string[],
        { adding = false }: { adding?: boolean } = {},
    ): Promise<NameStyles> {
        let views = renderedBy.get(context.session);
        if (!views) {
            views = new Map();
            renderedBy.set(context.session, views);
        }
        const drawn = new Set([...views.values()].flat());
        views.set(view, [...new Set([...(adding ? (views.get(view) ?? []) : []), ...things])]);
        // A thing a session stops drawing may stay in its view until the next reread; only a new one needs it.
        if (things.some((thing) => !drawn.has(thing))) renderedChanged(context.user);
        return nameStylesFor(context.user, things);
    }

    async function usedNameStyles(user: User, world: string | null, ids: string[]): Promise<UsedNameStyle[]> {
        if (ids.length === 0) return [];
        const found = await ports.readShared(user, world, ids);
        return ids.map((id, i) => {
            const s = found[i];
            return s
                ? { id, world: s.world, name: s.name as Data, nameStyle: nameStyleOf(s.nameStyle) }
                : { id, world: null, name: null, nameStyle: null };
        });
    }

    // Levels a thing's style resolves through, each with its stored style; null if the thing doesn't exist.
    async function chainOf(user: User, thing: string) {
        const [record] = await ports.readThings(user, [thing]);
        if (!record) return null;
        const own = nameStyleOf(record.nameStyle);
        const world = record.world !== null && record.world !== thing ? record.world : null;
        const [worldRecord] = world !== null ? await ports.readThings(user, [world]) : [null];
        const worldNameStyle = worldRecord ? nameStyleOf(worldRecord.nameStyle) : null;
        const worldName = (
            world !== null ? ((await ports.describe(user, world, 'world'))?.named.text ?? '') : ''
        ) as Data;
        const worldUses = await usedNameStyles(user, record.world, worldNameStyle?.uses ?? []);
        const uses = await usedNameStyles(user, record.world, own.uses ?? []);
        const shared = (used: UsedNameStyle, by: 'world' | 'thing'): Leveled => ({
            item: { kind: 'shared', level: { shared: { id: used.id, world: used.world } }, name: used.name, by },
            nameStyle: used.nameStyle ?? {},
        });
        const storedTheme = await ports.readTheme(user);
        const theme: Leveled = {
            item: { kind: 'theme', level: { theme: true } },
            nameStyle: nameStyleOf(storedTheme.nameStyle),
        };
        const ofWorld: Leveled[] =
            world !== null && worldNameStyle !== null
                ? [
                      ...worldUses.map((u) => shared(u, 'world')),
                      { item: { kind: 'world', level: { thing: world }, name: worldName }, nameStyle: worldNameStyle },
                  ]
                : [];
        const levels: Leveled[] = [
            theme,
            ...ofWorld,
            ...uses.map((u) => shared(u, 'thing')),
            { item: { kind: 'thing', level: { thing } }, nameStyle: own },
        ];
        return { record, own, uses, levels, theme: storedTheme };
    }

    async function readNameStyleView(context: ViewContext): Promise<NameStyleView> {
        const thing = open.get(context.session);
        if (thing === null) return { thing: null };
        const chain = await chainOf(context.user, thing);
        if (!chain) return { thing: null };
        const { record, own, uses, levels, theme } = chain;
        const described = await ports.describe(context.user, thing, record.kind);
        const uploaded = record.world !== null ? await ports.worldFonts(context.user, record.world) : [];
        const nameStyles = levels.map((l) => l.nameStyle);
        return {
            thing,
            kind: record.kind,
            world: record.world,
            named: {
                ...(described?.named ?? { thing, labelKind: 'name' }),
                text: (described?.named.text ?? '') as Data,
            },
            picture: {
                own: described?.picture ?? null,
                image: own.picture?.image === undefined ? null : storedImageUrl(own.picture.image),
                crop: own.picture?.crop ?? null,
            },
            levels: levels.map((l) => l.item),
            effectiveDeclarations: effectiveOf(nameStyles),
            placement: placementOf(nameStyles),
            own,
            uses,
            available: sharedItems(await ports.listShared(context.user, record.world)),
            fonts: [...appFonts(), ...uploaded.map(uploadedFont)],
            mark: markViewOf(theme),
            nameStyles: await nameStylesOf(context, NAME_STYLE_VIEW, [thing]),
        };
    }

    async function fontsAt(user: User, at: Level): Promise<FontsAllowed | 'missing'> {
        let world: string | null = null;
        if ('thing' in at) {
            const [record] = await ports.readThings(user, [at.thing]);
            if (!record) return 'missing';
            world = record.world;
        } else if ('shared' in at) {
            world = at.shared.world;
        }
        if (world === null) return new Set();
        return new Set((await ports.worldFonts(user, world)).map((f) => f.id));
    }

    // `theme`: the edit affects THEME_VIEW.
    const fromWrite = (written: NameStyleWriteStatus, rejected: Rejection[] = [], theme = false): ActionResult => {
        if (written === 'missing') return { rejected: NOT_FOUND, changed: [NAME_STYLE_VIEW] };
        if (typeof written === 'object') return { rejected: written.rejected, changed: [NAME_STYLE_VIEW] };
        // Store writes mark reading views via `storeChanged`, so `changed` is empty.
        return {
            changed: [],
            own: [NAME_STYLE_VIEW, RENDERED_VIEW, ...(theme ? [THEME_VIEW] : [])],
            outcome: { rejected },
        };
    };

    async function editLayer(
        context: ActionContext,
        at: Level,
        state: NameStyleState,
        change: (layer: Map<string, string>, fonts: FontsAllowed, rejected: Rejection[]) => void,
    ): Promise<ActionResult> {
        const fonts = await fontsAt(context.user, at);
        if (fonts === 'missing') return fromWrite('missing');
        const rejected: Rejection[] = [];
        const written = await ports.editNameStyle(who(context), at, (current) =>
            withLayer(nameStyleOf(current), state, (layer) => change(layer, fonts, rejected)),
        );
        return fromWrite(written, rejected);
    }

    // Edits `picture` on the thing's own style; null or undefined fields are removed.
    const editPicture = (
        context: ActionContext,
        thing: string,
        change: (picture: Picture) => { [K in keyof Picture]?: Picture[K] | null },
    ) =>
        ports.editNameStyle(who(context), { thing }, (current) => {
            const nameStyle = nameStyleOf(current);
            const changed = change({ ...nameStyle.picture });
            const picture: Picture = {};
            for (const [key, value] of Object.entries(changed) as [keyof Picture, unknown][])
                if (value !== null && value !== undefined) Object.assign(picture, { [key]: value });
            const next: StoredNameStyle = { ...nameStyle };
            delete next.picture;
            if (Object.keys(picture).length > 0) next.picture = picture;
            return next;
        });

    const setChecked =
        (layer: Map<string, string>, fonts: FontsAllowed, rejected: Rejection[]) =>
        (property: string, value: string) => {
            const checked = sanitizeDeclaration(property, value, fonts);
            if (isRejection(checked)) rejected.push(checked);
            else {
                layer.delete(checked.property);
                layer.set(checked.property, checked.value);
            }
        };

    const editThingUses = (
        context: ActionContext,
        thing: string,
        change: (uses: string[]) => string[] | { rejected: string },
    ) =>
        ports.editNameStyle(who(context), { thing }, (current) => {
            const nameStyle = nameStyleOf(current);
            const uses = change(nameStyle.uses ?? []);
            if (!Array.isArray(uses)) return uses;
            const next: StoredNameStyle = { ...nameStyle };
            delete next.uses;
            if (uses.length > 0) next.uses = uses;
            return next;
        });

    async function applyTo(
        context: ActionContext,
        { thing, what, from, to }: v.InferOutput<(typeof actions)['nameStyles.applyTo']>,
    ): Promise<ActionResult> {
        const chain = await chainOf(context.user, thing);
        if (!chain) return fromWrite('missing');
        const keys = chain.levels.map((l) => levelKey(l.item.level));
        const fromAt = keys.indexOf(levelKey(from));
        if (fromAt === -1) return { rejected: NOT_IN_CHAIN, changed: [NAME_STYLE_VIEW] };
        let target: Level;
        let targetAt: number;
        if ('newShared' in to) {
            const { name, world } = to.newShared;
            if (world !== null && world !== chain.record.world) return { rejected: NOT_AVAILABLE, changed: [] };
            if ((chain.own.uses ?? []).length >= MAX_USES) return { rejected: TOO_MANY_USES, changed: [] };
            const id = randomUUID();
            const made = await ports.makeShared(who(context), { id, world }, name);
            if (made !== 'ok') return fromWrite(made);
            const used = await editThingUses(context, thing, (uses) =>
                uses.length >= MAX_USES ? { rejected: TOO_MANY_USES } : [...uses, id],
            );
            if (used !== 'ok') return fromWrite(used);
            target = { shared: { id, world } };
            targetAt = keys.length - 1;
        } else {
            target = to;
            targetAt = keys.indexOf(levelKey(to));
            if (targetAt === -1) return { rejected: NOT_IN_CHAIN, changed: [NAME_STYLE_VIEW] };
            if (targetAt === fromAt) return fromWrite('ok');
        }
        const fromNameStyle = chain.levels[fromAt]?.nameStyle ?? {};
        const nameStyles = chain.levels.map((l) => l.nameStyle);
        const takeOff = targetAt < fromAt || 'newShared' in to;
        if ('state' in what) {
            const effectiveValues = new Map(effectiveOf(nameStyles)[what.state].map((d) => [d.property, d.value]));
            const own = new Map((fromNameStyle[what.state] ?? []).map((d) => [d.property, d.value]));
            const fonts = await fontsAt(context.user, target);
            if (fonts === 'missing') return fromWrite('missing');
            const rejected: Rejection[] = [];
            const written: string[] = [];
            const put = await ports.editNameStyle(who(context), target, (current) =>
                withLayer(nameStyleOf(current), what.state, (layer) => {
                    for (const property of what.properties) {
                        const value = own.get(property) ?? effectiveValues.get(property);
                        if (value === undefined) continue;
                        const checked = sanitizeDeclaration(property, value, fonts);
                        if (isRejection(checked)) rejected.push(checked);
                        else {
                            layer.delete(checked.property);
                            layer.set(checked.property, checked.value);
                            written.push(checked.property);
                        }
                    }
                }),
            );
            if (put !== 'ok' || !takeOff || written.length === 0) return fromWrite(put, rejected);
            const taken = await ports.editNameStyle(who(context), from, (current) =>
                withLayer(nameStyleOf(current), what.state, (layer) => {
                    for (const property of written) layer.delete(property);
                }),
            );
            return fromWrite(taken, rejected);
        }
        const placement = placementOf(nameStyles);
        const put = await ports.editNameStyle(who(context), target, (current) => {
            const next: StoredNameStyle = { ...nameStyleOf(current) };
            if ('note' in what) {
                const note = fromNameStyle.note ?? placement.note?.value;
                if (note !== undefined) next.note = note;
            } else {
                const before = fromNameStyle.picture?.before ?? placement.before?.value;
                const after = fromNameStyle.picture?.after ?? placement.after?.value;
                next.picture = {
                    ...next.picture,
                    ...(before === undefined ? {} : { before }),
                    ...(after === undefined ? {} : { after }),
                };
            }
            return next;
        });
        if (put !== 'ok' || !takeOff) return fromWrite(put);
        return fromWrite(
            await ports.editNameStyle(who(context), from, (current) => {
                const next: StoredNameStyle = { ...nameStyleOf(current) };
                if ('note' in what) delete next.note;
                else if (next.picture) {
                    const rest = { ...next.picture };
                    delete rest.before;
                    delete rest.after;
                    delete next.picture;
                    if (Object.keys(rest).length > 0) next.picture = rest;
                }
                return next;
            }),
        );
    }

    const feature = defineFeature({
        schemas: actions,
        saves: { 'nameStyles.writeCss': 'steps', 'nameStyles.makeShared': 'steps', 'nameStyles.applyTo': 'steps' },
        views: {
            [NAME_STYLE_VIEW]: readNameStyleView,
            [RENDERED_VIEW]: async (context: ViewContext): Promise<{ nameStyles: NameStyles }> => {
                const things = [...(renderedBy.get(context.session)?.values() ?? [])].flat();
                const theme = await ports.readTheme(context.user);
                return {
                    nameStyles: {
                        ...(await nameStylesFor(context.user, things, theme)),
                        mark: markViewOf(theme).effectiveMark,
                    },
                };
            },
            [THEME_VIEW]: async (context: ViewContext): Promise<ThemeView> => ({
                mark: markViewOf(await ports.readTheme(context.user)),
                shared: sharedItems(await ports.listShared(context.user, null)),
            }),
        },
        openFromStart: [RENDERED_VIEW],
        state: open,
        subject: async (user, session) => {
            const thing = await open.stored(user, session);
            if (thing === null) return null;
            const [record] = await ports.readThings(user, [thing]);
            if (!record || record.binned === true) return 'gone';
            const described = await ports.describe(user, thing, record.kind);
            return { name: described?.named.text ?? '' };
        },
        sessionClosed: (session) => {
            renderedBy.delete(session);
        },
        actions: {
            'nameStyles.open': async (context, { thing }) => {
                const [record] = await ports.readThings(context.user, [thing]);
                if (!record) return { rejected: NOT_FOUND, changed: [] };
                open.set(context.session, thing);
                return { changed: [], opensViews: [NAME_STYLE_VIEW, RENDERED_VIEW], own: [NAME_STYLE_VIEW] };
            },
            'nameStyles.setDeclarations': (context, { level, state, set, reset }) =>
                editLayer(context, level, state, (layer, fonts, rejected) => {
                    for (const property of reset) layer.delete(property.trim().toLowerCase());
                    const put = setChecked(layer, fonts, rejected);
                    for (const d of set) put(d.property, d.value);
                }),
            'nameStyles.writeCss': async (context, { thing, state, css, replaces, newAt }) => {
                const declarations = declarationsOfCss(css);
                if (!Array.isArray(declarations)) return { rejected: declarations.rejected, changed: [] };
                const chain = await chainOf(context.user, thing);
                if (!chain) return fromWrite('missing');
                const keys = chain.levels.map((l) => levelKey(l.item.level));
                const newAtIndex = keys.indexOf(levelKey(newAt));
                if (newAtIndex === -1) return { rejected: NOT_IN_CHAIN, changed: [NAME_STYLE_VIEW] };
                const supplier = new Map<string, { at: number; value: string }>();
                chain.levels.forEach((l, at) => {
                    for (const d of l.nameStyle[state] ?? []) supplier.set(d.property, { at, value: d.value });
                });
                const edits = new Map<number, { set: Map<string, string>; reset: Set<string> }>();
                const editAt = (at: number) => {
                    let found = edits.get(at);
                    if (!found) {
                        found = { set: new Map(), reset: new Set() };
                        edits.set(at, found);
                    }
                    return found;
                };
                const typed = new Set<string>();
                for (const d of declarations) {
                    const property = d.property.trim().toLowerCase();
                    typed.add(property);
                    const from = supplier.get(property);
                    if (from && from.value === d.value.trim().replace(/\s+/g, ' ')) continue;
                    editAt(from?.at ?? newAtIndex).set.set(property, d.value);
                }
                for (const raw of replaces) {
                    const property = raw.trim().toLowerCase();
                    const from = supplier.get(property);
                    if (!typed.has(property) && from) editAt(from.at).reset.add(property);
                }
                const rejected: Rejection[] = [];
                let written: NameStyleWriteStatus = 'ok';
                for (const [at, edit] of [...edits].sort(([a], [b]) => b - a)) {
                    const level = chain.levels[at]?.item.level;
                    if (!level) continue;
                    const fonts = await fontsAt(context.user, level);
                    if (fonts === 'missing') return fromWrite('missing', rejected);
                    written = await ports.editNameStyle(who(context), level, (current) =>
                        withLayer(nameStyleOf(current), state, (layer) => {
                            for (const property of edit.reset) layer.delete(property);
                            const put = setChecked(layer, fonts, rejected);
                            for (const [property, value] of edit.set) put(property, value);
                        }),
                    );
                    if (written !== 'ok') break;
                }
                return fromWrite(written, rejected);
            },
            'nameStyles.setPicture': async (context, { level, before, after }) =>
                fromWrite(
                    await ports.editNameStyle(who(context), level, (current) => {
                        const nameStyle = nameStyleOf(current);
                        const picture = { ...nameStyle.picture };
                        if (before === null) delete picture.before;
                        else picture.before = before;
                        if (after === null) delete picture.after;
                        else picture.after = after;
                        const next: StoredNameStyle = { ...nameStyle };
                        delete next.picture;
                        if (Object.keys(picture).length > 0) next.picture = picture;
                        return next;
                    }),
                ),
            'nameStyles.setNote': async (context, { level, note }) =>
                fromWrite(
                    await ports.editNameStyle(who(context), level, (current) => {
                        const next: StoredNameStyle = { ...nameStyleOf(current) };
                        delete next.note;
                        if (note !== null) next.note = note;
                        return next;
                    }),
                ),
            'nameStyles.makeShared': async (context, { name, world, usedBy }) => {
                if (usedBy !== null && world !== null) {
                    const [record] = await ports.readThings(context.user, [usedBy]);
                    if (!record) return fromWrite('missing');
                    if (record.world !== world) return { rejected: NOT_AVAILABLE, changed: [] };
                }
                const id = randomUUID();
                const made = await ports.makeShared(who(context), { id, world }, name);
                if (made !== 'ok' || usedBy === null)
                    return { ...fromWrite(made, [], world === null), outcome: { id, rejected: [] } };
                const used = await editThingUses(context, usedBy, (uses) =>
                    uses.length >= MAX_USES ? { rejected: TOO_MANY_USES } : [...uses, id],
                );
                return { ...fromWrite(used, [], world === null), outcome: { id, rejected: [] } };
            },
            'nameStyles.setMark': async (context, { change }) => {
                const colors = new Map<MarkState, string>();
                for (const state of MARK_STATES) {
                    const color = change[state]?.color;
                    if (typeof color !== 'string') continue;
                    const checked = markColor(color);
                    if ('rejected' in checked) return { rejected: `Highlight color: ${checked.rejected}`, changed: [] };
                    colors.set(state, checked.color);
                }
                const written = await ports.editMark(who(context), (current) => {
                    const mark = storedMark(current);
                    for (const state of MARK_STATES) {
                        const layer = change[state];
                        if (!layer) continue;
                        const next: Partial<MarkLayer> = { ...mark[state] };
                        if (layer.style === null) delete next.style;
                        else if (layer.style !== undefined) next.style = layer.style;
                        if (layer.color === null) delete next.color;
                        else if (layer.color !== undefined) next.color = colors.get(state) ?? layer.color;
                        if (layer.opacity === null) delete next.opacity;
                        else if (layer.opacity !== undefined) next.opacity = layer.opacity;
                        delete mark[state];
                        if (Object.keys(next).length > 0) mark[state] = next;
                    }
                    return mark;
                });
                return fromWrite(written, [], true);
            },
            'nameStyles.resetMark': async (context) =>
                fromWrite(await ports.editMark(who(context), () => ({})), [], true),
            'nameStyles.renameShared': async (context, { shared, name }) =>
                fromWrite(await ports.renameShared(who(context), shared, name), [], shared.world === null),
            'nameStyles.deleteShared': async (context, { shared }) =>
                fromWrite(await ports.deleteShared(who(context), shared), [], shared.world === null),
            'nameStyles.moveShared': async (context, { shared, to }) =>
                shared.world === to
                    ? fromWrite('ok')
                    : fromWrite(await ports.moveShared(who(context), shared, to), [], true),
            'nameStyles.use': async (context, { thing, shared, before }) => {
                const [record] = await ports.readThings(context.user, [thing]);
                if (!record) return fromWrite('missing');
                const [found] = await ports.readShared(context.user, record.world, [shared]);
                if (!found) return { rejected: NOT_AVAILABLE, changed: [NAME_STYLE_VIEW] };
                return fromWrite(
                    await editThingUses(context, thing, (uses) => {
                        const rest = uses.filter((id) => id !== shared);
                        if (rest.length >= MAX_USES) return { rejected: TOO_MANY_USES };
                        const at = before === null ? -1 : rest.indexOf(before);
                        return at === -1 ? [...rest, shared] : [...rest.slice(0, at), shared, ...rest.slice(at)];
                    }),
                );
            },
            'nameStyles.stopUsing': async (context, { thing, shared }) =>
                fromWrite(await editThingUses(context, thing, (uses) => uses.filter((id) => id !== shared))),
            'nameStyles.applyTo': async (context, payload) => {
                const result = await applyTo(context, payload);
                const made = 'newShared' in payload.to && payload.to.newShared.world === null;
                return made && !('rejected' in result)
                    ? { ...result, own: [...(result.own ?? result.changed), THEME_VIEW] }
                    : result;
            },
            'nameStyles.cropPicture': async (context, { thing, crop }) => {
                const kept = crop === null ? null : pictureCrop(crop);
                if (crop !== null && kept === null) return { rejected: BAD_CROP, changed: [] };
                return fromWrite(await editPicture(context, thing, (picture) => ({ ...picture, crop: kept })));
            },
            'nameStyles.useOwnPicture': async (context, { thing }) =>
                fromWrite(await editPicture(context, thing, (picture) => ({ ...picture, crop: null, image: null }))),
            'nameStyles.uploadPicture': async (context, { thing }) => {
                if (!context.upload) return { rejected: NO_PICTURE, changed: [] };
                const [record] = await ports.readThings(context.user, [thing]);
                if (!record) return fromWrite('missing');
                const stored = await ports.storeImage(who(context), context.upload);
                if ('rejected' in stored) return { rejected: stored.rejected, changed: [] };
                return fromWrite(
                    await editPicture(context, thing, (picture) => ({ ...picture, crop: null, image: stored.id })),
                );
            },
            'nameStyles.uploadFont': async (context, { world, name }) => {
                if (!context.upload) return { rejected: NO_UPLOAD, changed: [] };
                const made = await ports.uploadFont(who(context), world, context.upload, name);
                if (made === 'missing' || 'rejected' in made) return fromWrite(made);
                return { changed: [], own: [NAME_STYLE_VIEW], outcome: { id: made.id } };
            },
        },
    });
    return { feature, nameStylesOf, nameStylesFor };
}
