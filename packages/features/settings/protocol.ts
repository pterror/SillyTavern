import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';
import { textString } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import { BACKENDS, DRAWER_FIELDS, PAGE_PATHS, PAGE_TAGS, PLACES, SETTINGS, TAGS } from './settings-index.js';
import type { LayoutPlace } from './prompt-layout.ts';

import type {
    Backend,
    Control,
    DrawerField,
    Link,
    Mode,
    Option,
    PageTag,
    Predicate,
    SettingData,
    ShownSetting,
    Source,
    Tag,
    Text,
} from './settings-index.js';

export type { Predicate, Text };

// How the drawers draw a field: `choice` as radio buttons (a drawer field with `inputs`), `select` as a list,
// `text` as a text area, `json` as a text area holding JSON, `pick` as a searchable list of its source's options
// that also takes a typed value.
export type FieldKind = 'range' | 'number' | 'checkbox' | 'select' | 'choice' | 'text' | 'json' | 'pick';

// A shown setting the panels can draw, with its drawer bindings (packages/features/settings/drawer-fields.js).
// `path`: its first page path, for the drawers' bindings; absent if upstream has none. `id`: element id. `excludes`:
// setting of a number field set to 0 in the same write whenever this field is set nonzero. `generic`: the setting has
// no drawer bindings, so the field has a made-up id (`fieldOfSetting`).
export type Field = Omit<DrawerField, 'element'> & {
    id: string;
    setting: string;
    path?: string;
    kind: FieldKind;
    label: Text;
    help?: Text;
    links?: readonly Link[];
    unit?: Text;
    tags: readonly Tag[];
    backends?: readonly Backend[];
    mode?: Mode;
    min?: number;
    max?: number;
    step?: number;
    whole?: true;
    limit?: 'context' | 'response';
    options?: readonly Option[];
    monospace?: true;
    excludes?: string;
    generic?: true;
    // `pick`: where the options come from, whether the value is a list of them, and the source's `slot`
    // (setting.js `pick`).
    source?: Source;
    many?: true;
    slot?: string;
};

export type SamplerSelect = { manual: boolean; visible: readonly string[] };

export const LIMITS = {
    context: { locked: { min: 512, max: 8192, step: 64 }, unlocked: { min: 512, max: 512 * 1024, step: 512 } },
    response: { locked: { min: 16, max: 2048, step: 1 }, unlocked: { min: 16, max: 64 * 1024, step: 1 } },
} as const;

export type Range = { min: number | undefined; max: number | undefined; step: number | undefined };

export function rangeOf(field: Field, unlocked: boolean): Range {
    if (field.limit === undefined) return { min: field.min, max: field.max, step: field.step };
    const limit = LIMITS[field.limit][unlocked ? 'unlocked' : 'locked'];
    if (field.limit === 'context' && field.setting !== 'max_context')
        return { min: field.min, max: limit.max, step: field.step };
    return { ...limit };
}

const isShown = (data: SettingData): data is ShownSetting => data.label !== undefined;

// Drawn as the drawers draw `control`; undefined for controls they have no input for.
function drawn(
    control: Control,
    radios: boolean,
):
    | Pick<
          Field,
          'kind' | 'min' | 'max' | 'step' | 'whole' | 'limit' | 'options' | 'monospace' | 'source' | 'many' | 'slot'
      >
    | undefined {
    switch (control.kind) {
        case 'range':
            return {
                kind: 'range',
                min: control.min,
                max: control.max,
                step: control.step,
                ...(control.limit === undefined ? {} : { limit: control.limit }),
            };
        case 'number':
            return {
                kind: 'number',
                min: control.min,
                ...(control.max === undefined ? {} : { max: control.max }),
                step: control.step,
                ...(Number.isInteger(control.step) ? { whole: true } : {}),
            };
        case 'toggle':
            return { kind: 'checkbox' };
        case 'choice':
            return { kind: radios ? 'choice' : 'select', options: control.options };
        case 'text':
        case 'prompt':
            return { kind: 'text' };
        case 'code':
            return control.language === 'json' ? { kind: 'json' } : { kind: 'text', monospace: true };
        case 'pick':
            return {
                kind: 'pick',
                source: control.from,
                ...(control.many ? { many: true } : {}),
                ...(control.slot === undefined ? {} : { slot: control.slot }),
            };
        case 'color':
        case 'list':
        case 'editor':
            return undefined;
    }
}

function fieldOf(setting: string, data: SettingData, drawer: DrawerField | undefined, id: string): Field | undefined {
    const path = PAGE_PATHS[setting]?.[0];
    if (!isShown(data)) return undefined;
    const how = drawn(data.control, drawer?.inputs !== undefined);
    if (how === undefined) return undefined;
    const { element: _, ...bindings } = drawer ?? { element: id };
    return {
        ...bindings,
        ...how,
        id,
        setting,
        ...(path === undefined ? {} : { path }),
        label: data.label,
        tags: data.tags,
        ...(data.help === undefined ? {} : { help: data.help }),
        ...(data.links === undefined ? {} : { links: data.links }),
        ...(data.unit === undefined ? {} : { unit: data.unit }),
        ...(data.backends === undefined ? {} : { backends: data.backends }),
        ...(data.mode === undefined ? {} : { mode: data.mode }),
        ...(data.excludes === undefined ? {} : { excludes: data.excludes }),
    };
}

// Settings with drawer bindings, in settings-index.js order.
export const FIELDS: readonly Field[] = Object.entries(SETTINGS).flatMap(([name, data]) => {
    const drawer = DRAWER_FIELDS[name];
    return drawer === undefined ? [] : (fieldOf(name, data, drawer, drawer.element) ?? []);
});

const presented = new Map(FIELDS.map((field) => [field.setting, field]));
const generic = new Map<string, Field>();

// A setting moved into a place by a `meta:` statement may have no drawer bindings; its field gets an id from its name.
export function fieldOfSetting(setting: string): Field | undefined {
    const own = presented.get(setting);
    if (own !== undefined) return own;
    if (!generic.has(setting)) {
        const data = SETTINGS[setting];
        const field =
            data === undefined
                ? undefined
                : fieldOf(setting, data, undefined, `setting_${setting.replace(/[^A-Za-z0-9]+/g, '_')}`);
        if (field !== undefined) generic.set(setting, { ...field, generic: true });
    }
    return generic.get(setting);
}

// Whether pages can read and write the setting: colors, lists and those with an editor of their own have no field.
export const isEditable = (setting: string): boolean => {
    const data = SETTINGS[setting];
    return fieldOfSetting(setting) !== undefined || (data !== undefined && isShown(data));
};

const onPage = new Map<string, Field | null>();

// A setting's field on its generated settings page: drawn like a setting without drawer bindings, under an id of its
// own, since a drawer may hold the same setting in the same document. Undefined if the page can't edit the setting.
export function pageFieldOf(setting: string): Field | undefined {
    if (!onPage.has(setting)) {
        const data = SETTINGS[setting];
        const field =
            data === undefined
                ? undefined
                : fieldOf(setting, data, undefined, `page_${setting.replace(/[^A-Za-z0-9]+/g, '_')}`);
        onPage.set(setting, field ?? null);
    }
    return onPage.get(setting) ?? undefined;
}

// What belongs to one connection type: another's address, key or model means nothing to it, and its key isn't to be sent
// there.
export const SERVICE_OWN: readonly string[] = [
    'connection/mode',
    'connection/url',
    'connection/secret',
    'connection/proxy_password',
    'connection/model',
];

/** `connection/last_used` as it is in `values` (by setting name), with what the type in use there has now. */
export function lastUsedWith(values: Record<string, unknown>): Record<string, Record<string, unknown>> {
    const lastUsed = { ...(values['connection/last_used'] as Record<string, Record<string, unknown>> | undefined) };
    const type = values['connection/type'];
    if (typeof type === 'string' && type !== '')
        lastUsed[type] = Object.fromEntries(SERVICE_OWN.map((name) => [name, values[name] ?? SETTINGS[name]?.default]));
    return lastUsed;
}

/** What a `connection/type` is called; null for one there isn't. */
export const labelOfBackend = (type: string): Text | null =>
    Object.hasOwn(BACKENDS, type) ? BACKENDS[type as Backend] : null;

/** What the setting is called; null for a name that is none. */
export const labelOfSetting = (setting: string): Text | null =>
    Object.hasOwn(SETTINGS, setting) ? (SETTINGS[setting]!.label ?? null) : null;

// Looks up presented fields, then generic and page fields already created by `fieldOfSetting` and `pageFieldOf`.
export const fieldOfId = (id: string): Field | undefined =>
    FIELDS.find((field) => field.id === id) ??
    [...generic.values()].find((field) => field.id === id) ??
    [...onPage.values()].find((field) => field?.id === id) ??
    undefined;

export { PAGE_TAGS, TAGS };
export type { PageTag };

// The place (settings.js `PAGES`) and page tab id of page tag `tag`'s generated settings page.
export const placeOfPage = (tag: PageTag): string => `page/${tag}`;
export const pageIdOf = (tag: PageTag): string => `settings-${tag}`;
export const SETTINGS_PAGES: readonly PageSpec[] = PAGE_TAGS.map((tag) => ({ id: pageIdOf(tag), actsOnChat: true }));

export const SAMPLER_NAMES: readonly string[] = [
    ...new Set([
        ...FIELDS.flatMap((field) => (field.mode === 'text' ? (field.samplers ?? []) : [])),
        'logit_bias',
        'sampler_order',
        'sampler_priority',
        'samplers',
        'samplers_priorities',
    ]),
].sort();

export const VIEW = 'settings';
// What the settings at the tab's range give from outside: `LiveView`.
export const LIVE_VIEW = 'settings.live';
// The settings the page itself puts into effect (`isApplied` in applied.ts), resolved across all the tab's levels.
export const APPLIED_VIEW = 'settings.applied';

// By setting name, defaults included; a setting that resolves to nothing is left out.
export type AppliedView = Record<string, unknown>;

/** The custom property `schema` declares as its `token`, and what it is set to for `value`; null leaves it unset. */
export function tokenOf(schema: SettingData, value: unknown): { property: `--${string}`; value: string } | null {
    if (!('token' in schema)) return null;
    const property = schema.token;
    if (typeof value === 'number' && Number.isFinite(value))
        return { property, value: `${value}${schema.tokenUnit ?? ''}` };
    if (typeof value === 'boolean') return value ? { property, value: '1' } : null;
    return typeof value === 'string' && value !== '' ? { property, value } : null;
}

// `group`: the heading the option is listed under, in the order given.
export type PickOption = { value: string; label: Data; group?: Data };

// `options`: none until fetched. `failed`: why there are none, where they couldn't be had. `edits`: the source saves a typed value as a new option, and renames and removes
// options (`settings.pick.*`). `secret`: a typed value is a secret, never drawn or matched against options.
export type PickList = { options: readonly PickOption[] | null; failed?: Data; edits: boolean; secret: boolean };

// `ok`: `notes` are warnings to show with it; `balance` what the service says is left on the account, where it says;
// `answer` the service's status route answer (`checkConnection` in src/connection-check.js), which drawer code reads
// model lists from.
export type ConnectionStatus =
    | { state: 'checking' }
    | { state: 'ok'; model: Data | null; notes: readonly Data[]; balance: Data | null; answer: unknown }
    | { state: 'failed'; error: Data }
    | { state: 'skipped' };

// `picks`: by setting name, for the picks shown under the tab's connection. `status`: the connection's, shown on page
// tag `tag`'s page; null when the app has no status check.
export type LiveView = {
    picks: Record<string, PickList>;
    status: { tag: string; status: ConnectionStatus } | null;
};

// Cascade levels, broadest first. Each preset is its own level `preset:<key>`, placed where the cascade reads it: by default
// broader than `user`. A preset no level switches on is placed broader still, so it remains editable.
export const LEVELS = ['default', 'model', 'user', 'device', 'world', 'character', 'bookmarks', 'here', 'tab'] as const;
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

// -1 for a preset not in `present`.
export const positionOf = (level: Level, present: readonly Level[] = []): number => placed(present).indexOf(level);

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
export type PresentLevel = { level: Level; name: Data | null; on?: boolean };

// Settings the page holds outside the panel fields, resolved for the range:
// - `connection`: by page path.
// - `templates`: per kind (`power_user.<kind>`; the context template also carries its `power_user` settings).
// - `apis`: NovelAI and KoboldAI settings.
// - `completions`: chat and text completion settings.
// - `hashes`: per key; the page's saves are checked against them.
export type HeldSettings = {
    connection: Record<string, unknown>;
    templates: Record<'instruct' | 'context' | 'sysprompt' | 'reasoning', Record<string, unknown>>;
    apis: Record<'nai_settings' | 'kai_settings', Record<string, unknown>>;
    // Excludes the connection's keys.
    completions: Record<'oai_settings' | 'textgenerationwebui_settings', Record<string, unknown>>;
    hashes: Record<string, number>;
};

// Sets `aspect` for every setting in `set`. `aspect`: `value`, `order`,
// `on:<level id>` or `meta:<key>`.
export type Statement = { set: Predicate; aspect: string; value: unknown };

// Place id to predicate over setting metadata (settings-index.js).
export { PLACES, SETTINGS };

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
    // By setting name: the drawer fields' settings and the place members a field draws.
    values: Record<string, unknown>;
    sources: Record<string, Exclude<Level, 'default'>>;
    counts: Partial<Record<Level, number>>;
    // By setting name.
    ranges: Record<string, Range>;
    // `main`, `source`, `textgen`: upstream's main API, chat completion source and text completion type. `backend`:
    // the connection type, '' for none.
    api: { main: string; source: string; textgen: string; backend: Backend | ''; mode: Mode | '' };
    samplerSelects: Record<string, SamplerSelect>;
    // What the prompt layout in use, over every level, leaves out.
    withoutPlace: LayoutPlace[];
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
    // Write `setting` at `level`, else at the nearest broader level that can hold it, down to the broad end of the tab's
    // range. `reset` states the default; `unset` removes the statement.
    'settings.set': v.object({ setting: v.string(), level: v.custom<Level>(isLevel), value: v.unknown() }),
    'settings.unset': v.object({ setting: v.string(), level: v.custom<Level>(isLevel) }),
    'settings.reset': v.object({ setting: v.string(), level: v.custom<Level>(isLevel) }),
    'settings.range': v.object({ from: v.custom<Level>(isLevel), to: v.custom<Level>(isLevel) }),
    // At the range's top level. A preset switched on is read before presets that level switched on earlier.
    'settings.switch': v.object({ level: presetLevel, on: v.boolean() }),
    // Makes a preset stating the API `type` and what belongs to it, applies it in place of the connections applied at the
    // same level, and ends the range at it.
    'settings.newConnection': v.object({ name: v.pipe(v.string(), v.trim(), v.minLength(1)), type: v.string() }),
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
    // A typed value of pick `setting` saved by its source as a new option, which is then set like `settings.set`.
    'settings.pick.create': v.object({ setting: v.string(), level: v.custom<Level>(isLevel), value: v.string() }),
    'settings.pick.rename': v.object({
        setting: v.string(),
        value: v.string(),
        label: v.pipe(v.string(), v.minLength(1)),
    }),
    'settings.pick.remove': v.object({ setting: v.string(), value: v.string() }),
    // Fetches LIVE_VIEW's options and status again, though the settings they read are unchanged. `force`: asked by the
    // user; sources fetch past their own caches too.
    'settings.live.recheck': v.object({ force: v.optional(v.boolean()) }),
} satisfies ActionSchemas;

const pathSettings = new Map(
    Object.entries(PAGE_PATHS).flatMap(([name, paths]) => (paths[0] === undefined ? [] : [[paths[0], name] as const])),
);

// The setting whose first page path is `path`; for the drawers' bindings, which address upstream's objects.
export const settingAtPath = (path: string): string | undefined => pathSettings.get(path);

export function errorOf(field: Field, value: unknown, range: Range): string | null {
    const label = textString(field.label);
    switch (field.kind) {
        case 'range':
        case 'number': {
            if (typeof value !== 'number' || !Number.isFinite(value)) return `${label} must be a number.`;
            if (field.whole === true && !Number.isInteger(value)) return `${label} must be a whole number.`;
            if (range.min !== undefined && value < range.min) return `${label} must be at least ${range.min}.`;
            if (range.max !== undefined && value > range.max) return `${label} must be at most ${range.max}.`;
            return null;
        }
        case 'checkbox':
            return typeof value === 'boolean' ? null : `${label} must be on or off.`;
        case 'text':
            return typeof value === 'string' ? null : `${label} must be text.`;
        case 'json':
            return value === null || (typeof value === 'object' && !Array.isArray(value))
                ? null
                : `${label} must be a JSON object or empty.`;
        case 'select':
        case 'choice':
            return (field.options ?? []).some((option) => option.value === value)
                ? null
                : `${label} isn’t a valid choice.`;
        case 'pick':
            if (field.many !== true) return typeof value === 'string' ? null : `${label} must be text.`;
            return Array.isArray(value) && value.every((each) => typeof each === 'string')
                ? null
                : `${label} must be a list of texts.`;
    }
}
