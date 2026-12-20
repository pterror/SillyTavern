import * as v from 'valibot';
import type { ActionSchemas } from '@st/protocol';
import { PLACES, SETTINGS } from './settings-index.js';

import type { FieldHint, FieldKind, FieldOption, Predicate, SettingData } from './settings-index.js';

export type { FieldKind, Predicate };

// Built from a setting's metadata (settings-index.js). `path`: its first `page` path. `id`: element id. `family`:
// API family whose visibility rules apply; `common` if none.
export type Field = {
    id: string;
    setting: string;
    path: string;
    kind: FieldKind;
    label: string;
    family: 'cc' | 'textgen' | 'common' | 'worldInfo';
    // Path of a number field set to 0 in the same write whenever this field is set nonzero.
    excludes?: string;
    options?: readonly FieldOption[];
    hints?: readonly FieldHint[];
    // Derived from the default's type because the setting has no presentation metadata (`genericField`).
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

// Settings with presentation metadata, in settings-index.js order.
export const FIELDS: readonly Field[] = Object.entries(SETTINGS).flatMap(([name, data]) => fieldOf(name, data) ?? []);

const kindOfValue = (value: unknown): FieldKind =>
    typeof value === 'boolean'
        ? 'checkbox'
        : typeof value === 'number'
          ? 'number'
          : typeof value === 'string'
            ? 'text'
            : 'json';

// Field for a setting without presentation metadata (e.g. moved into a place by a `meta:` statement): labeled by
// name, kind from its default's type. Undefined for view settings and settings without a `page` path.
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

// Presented field, else a cached generic field, else undefined.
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

// Looks up presented fields, then generic fields already created by `fieldOfSetting`.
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

// Cascade levels, broadest first. `group` and `character` share a position since a tab has
// at most one chat owner. Each preset is its own level `preset:<key>`, placed where the cascade reads it: by default
// broader than `user`. A preset no level switches on is placed broader still, so it remains editable.
export const LEVELS = [
    'default',
    'model',
    'user',
    'device',
    'world',
    'group',
    'character',
    'bookmarks',
    'chat',
    'tab',
] as const;
export type PresetLevel = `preset:${string}`;
export type Level = (typeof LEVELS)[number] | PresetLevel;
// `from` is the broader end.
export type LevelRange = { from: Level; to: Level };

export const DEFAULT_RANGE: LevelRange = { from: 'default', to: 'user' };
export const FULL_RANGE: LevelRange = { from: 'default', to: 'tab' };

export const isPresetLevel = (level: string): level is PresetLevel => level.startsWith('preset:');
export const isLevel = (level: unknown): level is Level =>
    typeof level === 'string' && ((LEVELS as readonly string[]).includes(level) || isPresetLevel(level));

// LEVELS with each preset in `present` (broadest first) inserted right after the level preceding it in `present`.
function placed(present: readonly Level[]): Level[] {
    const out: Level[] = [...LEVELS];
    let after: Level = 'default';
    for (const level of present) {
        if (isPresetLevel(level)) out.splice(out.indexOf(after) + 1, 0, level);
        after = level;
    }
    return out;
}

// `character` maps to `group`'s position. -1 for a preset not in `present`.
export const positionOf = (level: Level, present: readonly Level[] = []): number =>
    placed(present).indexOf(level === 'character' ? 'group' : level);

// Levels of `present` within `range`, in `present` order.
export const levelsIn = (range: LevelRange, present: readonly Level[]): Level[] => {
    const at = (level: Level) => positionOf(level, present);
    return present.filter((level) => at(range.from) <= at(level) && at(level) <= at(range.to));
};

// Moves each end of `range` inward onto a level in `present` (broadest first, includes `default`). If no level lies
// between the ends, both land on the nearest present level at or broader than `to`. An end on a preset missing from
// `present` is replaced by DEFAULT_RANGE's end.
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

// `name`: the device's name (device level, if recorded) or the preset's name; otherwise null. `on` (presets only):
// whether the tab reads it.
export type PresentLevel = { level: Level; name: string | null; on?: boolean };

// Settings the page holds outside the panel fields, resolved for the range:
// - `connection`: by page path.
// - `templates`: per kind (`power_user.<kind>`; the context template also carries its `power_user` settings).
// - `apis`: NovelAI and KoboldAI settings.
// - `completions`: chat and text completion settings.
// - `theme`: by `power_user` key.
// - `hashes`: per key; the page's saves are checked against them.
export type HeldSettings = {
    connection: Record<string, unknown>;
    templates: Record<'instruct' | 'context' | 'sysprompt' | 'reasoning', Record<string, unknown>>;
    apis: Record<'nai_settings' | 'kai_settings', Record<string, unknown>>;
    // Excludes the connection's keys.
    completions: Record<'oai_settings' | 'textgenerationwebui_settings', Record<string, unknown>>;
    theme: Record<string, unknown>;
    hashes: Record<string, number>;
};

// Sets `aspect` for every setting in `set`. `aspect`: `value`, `order`,
// `on:<level id>` or `meta:<key>`.
export type Statement = { set: Predicate; aspect: string; value: unknown };

// Place id to predicate over setting metadata (settings-index.js).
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

// Settings whose resolution doesn't converge, with the responsible statements (those that cover them in some orders
// visited by the cycle but not others), each with its level and index.
export type Cycle = { settings: string[]; statements: { level: Level; at: number; statement: Statement }[] };

export type SettingsView = {
    // Broadest first.
    levels: PresentLevel[];
    // Per place, settings matched under the tab's resolved metadata, in settings-index.js order.
    places: Record<string, string[]>;
    // Per level, places containing a setting one of its statements is about.
    touches: Partial<Record<Level, string[]>>;
    // Per preset the tab reads, the narrowest level whose statements switch it on (possibly another preset).
    switches: Partial<Record<PresetLevel, Level>>;
    // Settings whose order, switches or metadata don't converge, as read at the cycle's first repeat.
    cycles: Cycle[];
    // Statements of `range.to`, closest-wins first; null when `range.to` is `default`.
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

const presetLevel = v.custom<PresetLevel>((level) => typeof level === 'string' && isPresetLevel(level));

export const actions = {
    'settings.set': v.object({ path: v.string(), value: v.unknown() }),
    'settings.unset': v.object({ path: v.string() }),
    'settings.reset': v.object({ path: v.string() }),
    'settings.range': v.object({ from: v.custom<Level>(isLevel), to: v.custom<Level>(isLevel) }),
    // At the range's top level. A preset switched on is read before presets that level switched on earlier.
    'settings.switch': v.object({ level: presetLevel, on: v.boolean() }),
    'settings.fitContext': v.object({ size: v.pipe(v.number(), v.integer(), v.minValue(1)) }),
    'settings.neutralize': v.object({}),
    'settings.samplers': v.object({
        backend: v.optional(v.string()),
        manual: v.optional(v.boolean()),
        visible: v.optional(v.array(v.picklist(SAMPLER_NAMES))),
    }),
    'settings.samplers.reset': v.object({ backend: v.optional(v.string()) }),
    // Edit statements of preset `level`, else of the range's top level. move/remove are rejected unless the statement
    // at the index equals `saw`. add prepends, replacing any statement with the same set and aspect.
    'settings.statements.move': v.object({
        from: v.pipe(v.number(), v.integer()),
        to: v.pipe(v.number(), v.integer()),
        saw: statement,
        level: v.optional(presetLevel),
    }),
    'settings.statements.remove': v.object({
        at: v.pipe(v.number(), v.integer()),
        saw: statement,
        level: v.optional(presetLevel),
    }),
    'settings.statements.add': v.object({ statement, level: v.optional(presetLevel) }),
    'settings.samplers.import': v.record(v.string(), v.object({ manual: v.boolean(), visible: v.array(v.string()) })),
} satisfies ActionSchemas;

const byPath = new Map(FIELDS.map((field) => [field.path, field]));
const pathSettings = new Map(
    Object.entries(SETTINGS).flatMap(([name, data]) =>
        data.page?.[0] === undefined ? [] : [[data.page[0], name] as const],
    ),
);

// Presented field at `path`, else the generic field of the setting there.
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
