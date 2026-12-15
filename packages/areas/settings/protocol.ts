import * as v from 'valibot';
import type { ActionSchemas } from '@st/protocol';
import { PLACES, SETTINGS } from './settings-index.js';

import type { FieldHint, FieldKind, FieldOption, Predicate, SettingData } from './settings-index.js';

export type { FieldKind, Predicate };

// A setting with a field: its name, the page's path of it (its first `page`), and how its field shows it, all from
// its metadata (settings-index.js). `id` is its element's; `family` the API family whose rules show it, `common`
// for none of these.
export type Field = {
    id: string;
    setting: string;
    path: string;
    kind: FieldKind;
    label: string;
    family: 'cc' | 'textgen' | 'common' | 'worldInfo';
    // The path of a number field this one turns off: set to anything but 0, this sets that one to 0 in the same write.
    excludes?: string;
    options?: readonly FieldOption[];
    hints?: readonly FieldHint[];
    // Drawn from the setting's type alone: the setting has no presentation of its own (`genericField`).
    generic?: true;
} & Omit<SettingData, 'kind' | 'label' | 'family' | 'excludes' | 'options' | 'hints'>;

export type SamplerSelect = { manual: boolean; visible: readonly string[] };

export const SERVER_FAMILIES: readonly Field['family'][] = ['cc', 'textgen', 'common', 'worldInfo'];

export const LIMITS = {
    context: { locked: { min: 512, max: 8192, step: 64 }, unlocked: { min: 512, max: 512 * 1024, step: 512 } },
    response: { locked: { min: 16, max: 2048, step: 1 }, unlocked: { min: 16, max: 64 * 1024, step: 1 } },
} as const;

export type Range = { min: number | undefined; max: number | undefined; step: number | undefined };

export function rangeOf(field: Field, unlocked: boolean): Range {
    if (field.limits === undefined) return { min: field.min, max: field.max, step: field.step };
    const limit = LIMITS[field.limits][unlocked ? 'unlocked' : 'locked'];
    if (field.limits === 'context' && field.id !== 'max_context')
        return { min: field.min, max: limit.max, step: field.step };
    return { ...limit };
}

const FAMILIES: readonly string[] = ['cc', 'textgen', 'worldInfo'];

function fieldOf(setting: string, data: SettingData): Field | undefined {
    const path = data.page?.[0];
    if (data.kind === undefined || path === undefined) return undefined;
    const { kind, label = setting, element = setting, family, excludes, ...rest } = data;
    const excluded = excludes === undefined ? undefined : SETTINGS[excludes]?.page?.[0];
    return {
        ...rest,
        id: element,
        setting,
        path,
        kind,
        label,
        family: family !== undefined && FAMILIES.includes(family) ? (family as Field['family']) : 'common',
        ...(excluded === undefined ? {} : { excludes: excluded }),
    };
}

// Every setting with a field, in settings-index.js's order.
export const FIELDS: readonly Field[] = Object.entries(SETTINGS).flatMap(([name, data]) => fieldOf(name, data) ?? []);

const kindOfValue = (value: unknown): FieldKind =>
    typeof value === 'boolean'
        ? 'checkbox'
        : typeof value === 'number'
          ? 'number'
          : typeof value === 'string'
            ? 'text'
            : 'json';

// The field of a setting without presentation of its own, which a `meta:` statement moved into a place: named by the
// setting's name, edited as its default's type. None for a view setting or one the page holds no value of.
function genericField(setting: string, data: SettingData): Field | undefined {
    const path = data.page?.[0];
    if (path === undefined || data.view === true) return undefined;
    return {
        ...fieldOf(setting, {
            ...data,
            kind: kindOfValue(data.default),
            label: setting,
            element: `setting_${setting.replace(/[^A-Za-z0-9]+/g, '_')}`,
        }),
        generic: true,
    } as Field;
}

const presented = new Map(FIELDS.map((field) => [field.setting, field]));
const generic = new Map<string, Field>();

// A setting's field: its own, else one drawn from its type; none for a setting no field can show.
export function fieldOfSetting(setting: string): Field | undefined {
    const own = presented.get(setting);
    if (own !== undefined) return own;
    if (!generic.has(setting)) {
        const data = SETTINGS[setting];
        const field = data === undefined ? undefined : genericField(setting, data);
        if (field !== undefined) generic.set(setting, field);
    }
    return generic.get(setting);
}

// The field of an element's id: a presented field's, else a generic field's made before.
export const fieldOfId = (id: string): Field | undefined =>
    FIELDS.find((field) => field.id === id) ?? [...generic.values()].find((field) => field.id === id);

export const SAMPLER_NAMES: readonly string[] = [
    ...new Set([
        ...FIELDS.flatMap((field) => (field.family === 'textgen' ? (field.samplers ?? []) : [])),
        'logit_bias',
        'sampler_order',
        'sampler_priority',
        'samplers',
        'samplers_priorities',
    ]),
].sort();

export const VIEW = 'settings';

// The levels settings are read and written at, broadest first: the defaults, then the cascade's levels from the user's
// to the tab's (docs/design/settings.md). A chat's owner is a character or a group, which share one position: a tab
// has at most one of them. Each preset is a level of its own, `preset:<key>`: one switched on where the cascade reads
// it, by default broader than the user's; one no level switches on broader than those, so it can be edited.
export const LEVELS = ['default', 'user', 'device', 'world', 'group', 'character', 'bookmarks', 'chat', 'tab'] as const;
export type PresetLevel = `preset:${string}`;
export type Level = (typeof LEVELS)[number] | PresetLevel;
// `from` is the broader end.
export type LevelRange = { from: Level; to: Level };

export const DEFAULT_RANGE: LevelRange = { from: 'default', to: 'user' };
export const FULL_RANGE: LevelRange = { from: 'default', to: 'tab' };

export const isPresetLevel = (level: string): level is PresetLevel => level.startsWith('preset:');
export const isLevel = (level: unknown): level is Level =>
    typeof level === 'string' && ((LEVELS as readonly string[]).includes(level) || isPresetLevel(level));

// Every level in its place, broadest first: the shipped levels, and each preset of `present` (broadest first) right
// below the level `present` has above it.
function placed(present: readonly Level[]): Level[] {
    const out: Level[] = [...LEVELS];
    let after: Level = 'default';
    for (const level of present) {
        if (isPresetLevel(level)) out.splice(out.indexOf(after) + 1, 0, level);
        after = level;
    }
    return out;
}

// A level's position among `present`'s, a character's and a group's the same; -1 for a preset `present` hasn't.
export const positionOf = (level: Level, present: readonly Level[] = []): number =>
    placed(present).indexOf(level === 'character' ? 'group' : level);

// The levels of `present` within `range`, in the order `present` gives them.
export const levelsIn = (range: LevelRange, present: readonly Level[]): Level[] => {
    const at = (level: Level) => positionOf(level, present);
    return present.filter((level) => at(range.from) <= at(level) && at(level) <= at(range.to));
};

// `range` with each end moved inward onto a level of `present` (broadest first, holding `default`); with none between
// its ends, both on the nearest present level below `to`. An end on a preset `present` hasn't is the default's.
export function rangeWithin(range: LevelRange, present: readonly Level[]): LevelRange {
    const at = (level: Level) => positionOf(level, present);
    const ends = {
        from: at(range.from) === -1 ? DEFAULT_RANGE.from : range.from,
        to: at(range.to) === -1 ? DEFAULT_RANGE.to : range.to,
    };
    const to = [...present].reverse().find((level) => at(level) <= at(ends.to)) ?? 'default';
    const from = present.find((level) => at(level) >= at(ends.from)) ?? to;
    return at(from) <= at(to) ? { from, to } : { from: to, to };
}

// A level a tab has; `name`: the device's, for the device level when it has a record, and a preset's; `on`, of a
// preset: whether the tab reads it.
export type PresentLevel = { level: Level; name: string | null; on?: boolean };

// The settings the page holds and shows outside the panel's fields, as the range resolves them: the connection settings
// by their paths in the page's settings; each template's values by its kind (`power_user.<kind>`, the context template's
// with its settings on `power_user`); NovelAI's and KoboldAI's settings; the chat and text completion settings; the
// theme's; and the key hashes of all these, which the page's saves are checked against.
export type HeldSettings = {
    connection: Record<string, unknown>;
    templates: Record<'instruct' | 'context' | 'sysprompt' | 'reasoning', Record<string, unknown>>;
    apis: Record<'nai_settings' | 'kai_settings', Record<string, unknown>>;
    // The chat and text completion settings, by key, but for the connection's.
    completions: Record<'oai_settings' | 'textgenerationwebui_settings', Record<string, unknown>>;
    // The theme's settings, by their keys in `power_user`.
    theme: Record<string, unknown>;
    hashes: Record<string, number>;
};

// A value for every setting of a set (docs/design/settings.md, Statements); `aspect`: `value`, `order`,
// `on:<level id>` or `meta:<key>`.
export type Statement = { set: Predicate; aspect: string; value: unknown };

// The places of the interface, each a predicate over settings' metadata, by id (settings-index.js).
export { PLACES };

export function isPredicate(value: unknown): value is Predicate {
    if (typeof value === 'boolean') return true;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const p = value as Record<string, unknown>;
    const keys = Object.keys(p).sort().join(',');
    if (keys === 'and' || keys === 'or') return Array.isArray(p[keys]) && (p[keys] as unknown[]).every(isPredicate);
    if (keys === 'not') return isPredicate(p['not']);
    if (keys === 'has') return typeof p['has'] === 'string';
    return (keys === 'equals,key' || keys === 'contains,key') && typeof p['key'] === 'string';
}

const isAspect = (aspect: unknown): aspect is string =>
    typeof aspect === 'string' && /^(value|order|on:.+|meta:.+)$/.test(aspect);

const statement = v.object({
    set: v.custom<Predicate>(isPredicate, 'Not a set of settings.'),
    aspect: v.custom<string>(isAspect, 'Not an aspect.'),
    value: v.unknown(),
});

// Settings that don't settle, with the statements that make it so (those covering them in some orders the cycle reads
// and not in others): each at its level and index in that level's statements.
export type Cycle = { settings: string[]; statements: { level: Level; at: number; statement: Statement }[] };

export type SettingsView = {
    // The levels the tab has, broadest first.
    levels: PresentLevel[];
    // Each place's settings, as their metadata resolves for the tab, in settings-index.js's order.
    places: Record<string, string[]>;
    // Each level's places: those with a setting one of its statements is about.
    touches: Partial<Record<Level, string[]>>;
    // The settings whose order, switches or metadata don't settle, read at the cycle's first repeat.
    cycles: Cycle[];
    // The statements of the range's top level, closest-wins first, as an edit there changes them; null at the defaults.
    statements: Statement[] | null;
    // Within `levels`.
    range: LevelRange;
    values: Record<string, unknown>;
    sources: Record<string, Exclude<Level, 'default'>>;
    counts: Partial<Record<Level, number>>;
    ranges: Record<string, Range>;
    api: { main: string; source: string; textgen: string };
    samplerSelects: Record<string, SamplerSelect>;
    held: HeldSettings;
};

export function samplerSelectOf(
    view: Pick<SettingsView, 'samplerSelects' | 'api'>,
    backend: string = view.api.textgen,
): SamplerSelect {
    return view.samplerSelects[backend] ?? { manual: false, visible: [] };
}

export const actions = {
    'settings.set': v.object({ path: v.string(), value: v.unknown() }),
    'settings.unset': v.object({ path: v.string() }),
    'settings.reset': v.object({ path: v.string() }),
    'settings.range': v.object({ from: v.custom<Level>(isLevel), to: v.custom<Level>(isLevel) }),
    // Switches a preset on or off at the range's top level; switched on, it is read before the presets that level
    // switched on before.
    'settings.switch': v.object({
        level: v.custom<PresetLevel>((level) => typeof level === 'string' && isPresetLevel(level)),
        on: v.boolean(),
    }),
    'settings.fitContext': v.object({ size: v.pipe(v.number(), v.integer(), v.minValue(1)) }),
    'settings.neutralize': v.object({}),
    'settings.samplers': v.object({
        backend: v.optional(v.string()),
        manual: v.optional(v.boolean()),
        visible: v.optional(v.array(v.picklist(SAMPLER_NAMES))),
    }),
    'settings.samplers.reset': v.object({ backend: v.optional(v.string()) }),
    // Edits the statements of the range's top level, on the list as `saw` was found at its index: moves one, takes one
    // away, or puts one first (replacing one about the same set and aspect).
    'settings.statements.move': v.object({
        from: v.pipe(v.number(), v.integer()),
        to: v.pipe(v.number(), v.integer()),
        saw: statement,
    }),
    'settings.statements.remove': v.object({ at: v.pipe(v.number(), v.integer()), saw: statement }),
    'settings.statements.add': v.object({ statement }),
    'settings.samplers.import': v.record(v.string(), v.object({ manual: v.boolean(), visible: v.array(v.string()) })),
} satisfies ActionSchemas;

const byPath = new Map(FIELDS.map((field) => [field.path, field]));
const pathSettings = new Map(
    Object.entries(SETTINGS).flatMap(([name, data]) =>
        data.page?.[0] === undefined ? [] : [[data.page[0], name] as const],
    ),
);

// The field of a page's path: a presented field's, else the generic field of the setting there.
export const fieldAt = (path: string): Field | undefined => {
    const own = byPath.get(path);
    if (own !== undefined) return own;
    const setting = pathSettings.get(path);
    return setting === undefined ? undefined : fieldOfSetting(setting);
};

const shapeOf = (value: unknown) => (Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value);

export function errorOf(field: Field, value: unknown, range: Range): string | null {
    switch (field.kind) {
        case 'range':
        case 'number': {
            if (typeof value !== 'number' || !Number.isFinite(value)) return `${field.label} must be a number.`;
            if (field.whole === true && !Number.isInteger(value)) return `${field.label} must be a whole number.`;
            if (range.min !== undefined && value < range.min) return `${field.label} must be at least ${range.min}.`;
            if (range.max !== undefined && value > range.max) return `${field.label} must be at most ${range.max}.`;
            return null;
        }
        case 'checkbox':
            return typeof value === 'boolean' ? null : `${field.label} must be on or off.`;
        case 'text':
            return typeof value === 'string' ? null : `${field.label} must be text.`;
        case 'json':
            if (field.generic === true) {
                const shipped = SETTINGS[field.setting]?.default;
                return shipped === undefined || shipped === null || shapeOf(shipped) === shapeOf(value)
                    ? null
                    : `${field.label} must be of type ${shapeOf(shipped)}.`;
            }
            return value === null || (typeof value === 'object' && !Array.isArray(value))
                ? null
                : `${field.label} must be a JSON object or empty.`;
        case 'select':
        case 'choice':
            return (field.options ?? []).some((option) => option.value === value)
                ? null
                : `${field.label} isn’t a valid choice.`;
    }
}
