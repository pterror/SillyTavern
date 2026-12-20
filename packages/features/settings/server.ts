import {
    FIELDS,
    VIEW,
    DEFAULT_RANGE,
    FULL_RANGE,
    isLevel,
    isPresetLevel,
    LIMITS,
    SAMPLER_NAMES,
    actions,
    fieldOfSetting,
    rangeOf,
    rangeWithin,
    errorOf,
    positionOf,
} from './protocol.ts';
import type {
    Cycle,
    Field,
    HeldSettings,
    Level,
    LevelRange,
    Predicate,
    PresentLevel,
    Range,
    SamplerSelect,
    SettingsView,
    Statement,
} from './protocol.ts';
import { SETTINGS } from './settings-index.js';
import { rangeOnStops } from './sources.ts';
import type { ChatOwner } from '@st/protocol';
import { levelName } from '@st/protocol/levels';
import { defineFeature } from '@st/server-ui';
import type { ActionResult, ChatRef, User, ViewContext } from '@st/server-ui';
import { MINUS_ONE_BACKENDS, NO_CONNECTION, limitsOfConnection } from './model-limits.ts';
import type { LimitedConnection, ModelLists, ModelRecord } from './model-limits.ts';

const USER_RANGE: LevelRange = { from: 'default', to: 'user' };

export type Ports = {
    // The cascade reads the tab's own levels (tab, device, line) from `context` in addition to `owner`'s. `settings`
    // and `sources` are in upstream's format, by page path; `values` and `valueSources` are by setting name.
    view(
        context: ViewContext,
        owner: ChatOwner | null,
        range: LevelRange,
    ): Promise<{
        settings: Record<string, unknown>;
        sources: Record<string, string>;
        values: Record<string, unknown>;
        valueSources: Record<string, string>;
        connection?: LimitedConnection;
    }>;
    // Broadest first.
    levels(context: ViewContext, owner: ChatOwner | null): Promise<PresentLevel[]>;
    // Writes each entry at the range's top level, else at the nearest narrower level in the range that holds it.
    // Writes nothing if some entry has no such level. Resolves to a rejection reason, or null on success.
    write(
        context: ViewContext,
        owner: ChatOwner | null,
        range: LevelRange,
        entries: [settingOrPath: string, value: unknown][],
    ): Promise<string | null>;
    // Switches preset `key` at the range's top level. Resolves to a rejection reason, or null on success.
    switchPreset(
        context: ViewContext,
        owner: ChatOwner | null,
        range: LevelRange,
        key: string,
        on: boolean,
    ): Promise<string | null>;
    // Extracts from `view`'s `settings` the parts the page holds outside the panel fields.
    held(settings: Record<string, unknown>): HeldSettings;
    ownerOf(user: User, chat: ChatRef): Promise<ChatOwner | null>;
    models(user: User, source: string): readonly ModelRecord[];
    // By setting name; settings missing have no default of the app's own.
    defaults(): Record<string, unknown>;
    // Per place in PLACES: `members`, settings matched under the tab's resolved metadata (settings-index.js order).
    // `touching`: per level, the places it has statements about. `cycles`: settings whose resolution doesn't converge.
    places(
        context: ViewContext,
        owner: ChatOwner | null,
    ): Promise<{ members: Record<string, string[]>; touching: Record<string, string[]>; cycles: Cycle[] }>;
    // Settings matching `set` under the tab's resolved metadata.
    covered(context: ViewContext, owner: ChatOwner | null, set: Predicate): Promise<string[]>;
    // Statements at `level`, in the order edits address them; null if the tab lacks the level.
    statements(context: ViewContext, owner: ChatOwner | null, level: Level): Promise<Statement[] | null>;
    // `list`: move or remove one statement; rejected unless the statement at the index still equals `saw`. `put`:
    // prepend statements. Resolves to a rejection reason, or null on success.
    editStatements(
        context: ViewContext,
        owner: ChatOwner | null,
        level: Level,
        change:
            | {
                  list:
                      | { move: { from: number; to: number; saw: Statement } }
                      | { remove: { at: number; saw: Statement } };
              }
            | { put: Statement[] },
    ): Promise<string | null>;
    // View settings (`view: true`), stated at the tab level unless their order says otherwise.
    viewState(context: ViewContext, name: string): Promise<unknown>;
    setViewState(context: ViewContext, name: string, value: unknown): Promise<void>;
};

const RANGE_STATE = 'settings_panel/range';

const isRange = (value: unknown): value is LevelRange =>
    typeof value === 'object' &&
    value !== null &&
    isLevel((value as LevelRange).from) &&
    isLevel((value as LevelRange).to);

const valueAt = (settings: Record<string, unknown>, path: string): unknown =>
    path
        .split('.')
        .reduce<unknown>(
            (at, key) => (at !== null && typeof at === 'object' ? (at as Record<string, unknown>)[key] : undefined),
            settings,
        );

function rangesFor(settings: Record<string, unknown>, models: ModelLists, connection: LimitedConnection) {
    const ranges: Record<string, Range> = {};
    const unlocked = valueAt(settings, 'power_user.max_context_unlocked') === true;
    for (const field of FIELDS) if (field.limit !== undefined) ranges[field.id] = rangeOf(field, unlocked);
    const limits = limitsOfConnection(
        connection,
        valueAt(settings, 'oai_settings.max_context_unlocked') === true,
        models,
    );
    ranges['openai_max_context'] = { min: 512, max: limits.context, step: 1 };
    ranges['temp_openai'] = { min: 0, max: limits.temperature, step: 0.01 };
    ranges['freq_pen_openai'] = { ...limits.penalties, step: 0.01 };
    ranges['pres_pen_openai'] = { ...limits.penalties, step: 0.01 };
    const minusOne = MINUS_ONE_BACKENDS.includes(connection.textType);
    ranges['top_k_textgenerationwebui'] = { min: minusOne ? -1 : 0, max: 500, step: 1 };
    ranges['mirostat_mode_textgenerationwebui'] = { min: 0, max: 2, step: minusOne ? 2 : 1 };
    return ranges;
}

const SAMPLER_SELECT = 'power_user.sampler_select';

const NO_BACKEND = 'No text completion backend is in use.';

function neutralOf(backend: string): Record<string, unknown> {
    return {
        temp: 1,
        top_k: MINUS_ONE_BACKENDS.includes(backend) ? -1 : 0,
        top_p: 1,
        min_p: 0,
        rep_pen: 1,
        rep_pen_range: 0,
        rep_pen_decay: 0,
        dynatemp: false,
        seed: -1,
        ban_eos_token: false,
        do_sample: true,
        add_bos_token: true,
        temperature_last: true,
        skip_special_tokens: true,
        include_reasoning: true,
        top_a: 0,
        mirostat_mode: 0,
        mirostat_tau: 5,
        mirostat_eta: 0.1,
        tfs: 1,
        epsilon_cutoff: 0,
        eta_cutoff: 0,
        encoder_rep_pen: 1,
        freq_pen: 0,
        presence_pen: 0,
        skew: 0,
        no_repeat_ngram_size: 0,
        speculative_ngram: false,
        min_length: 0,
        num_beams: 1,
        length_penalty: 1,
        penalty_alpha: 0,
        typical_p: 1,
        guidance_scale: 1,
        smoothing_factor: 0,
        smoothing_curve: 1,
        dry_allowed_length: 2,
        dry_multiplier: 0,
        dry_base: 1.75,
        dry_penalty_last_n: 0,
        xtc_threshold: 0.1,
        xtc_probability: 0,
        nsigma: 0,
        min_keep: 0,
        adaptive_target: -0.01,
        adaptive_decay: 0.9,
    };
}

function samplerSelectsOf(settings: Record<string, unknown>): Record<string, SamplerSelect> {
    const stored = valueAt(settings, SAMPLER_SELECT);
    if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return {};
    const selects: Record<string, SamplerSelect> = {};
    for (const [backend, select] of Object.entries(stored as Record<string, unknown>)) {
        if (typeof select !== 'object' || select === null) continue;
        const { manual, visible } = select as { manual?: unknown; visible?: unknown };
        selects[backend] = {
            manual: manual === true,
            visible: Array.isArray(visible)
                ? visible.filter((name): name is string => SAMPLER_NAMES.includes(name))
                : [],
        };
    }
    return selects;
}

// Rejection reason if `value` is invalid for any of `names`, else null. Settings with a field use the field's
// validation; others require the type of their default.
function valueError(names: readonly string[], value: unknown): string | null {
    if (names.length === 0) return 'The set covers no setting.';
    const byName = new Map(FIELDS.map((field) => [field.setting, field]));
    for (const name of names) {
        const field: Field | undefined = byName.get(name);
        if (field !== undefined) {
            const error = errorOf(field, value, { min: field.min, max: field.max, step: field.step });
            if (error !== null) return error;
            continue;
        }
        const shipped = SETTINGS[name]?.default;
        if (shipped === undefined || shipped === null) continue;
        const kind = (x: unknown) => (Array.isArray(x) ? 'array' : x === null ? 'null' : typeof x);
        if (kind(shipped) !== kind(value)) return `${name} takes a value of type ${kind(shipped)}.`;
    }
    return null;
}

// Rejection reason, or null if valid.
async function statementError(statement: Statement, covered: () => Promise<string[]>): Promise<string | null> {
    const { aspect, value } = statement;
    if (aspect === 'value') return valueError(await covered(), value);
    if (aspect === 'order')
        return Array.isArray(value) && value.every((id) => typeof id === 'string')
            ? null
            : 'An order is a list of levels.';
    if (aspect.startsWith('on:')) return typeof value === 'boolean' ? null : 'A level is switched on or off.';
    if (aspect === 'meta:name') return 'A setting’s name can’t be changed.';
    return null;
}

const isSource = (value: string): value is Exclude<Level, 'default'> => isLevel(value) && value !== 'default';

// `followRange`: views of other features that read the range via `tabRange`; they are marked changed when it changes.
// The range is stored as tab view state.
export function settingsFeature(ports: Ports, { followRange = [] }: { followRange?: string[] } = {}) {
    const ownerOf = async (context: ViewContext) => (context.chat ? ports.ownerOf(context.user, context.chat) : null);
    const presentRange = async (context: ViewContext) => {
        const [stated, levels] = await Promise.all([
            ports.viewState(context, RANGE_STATE),
            ownerOf(context).then((owner) => ports.levels(context, owner)),
        ]);
        const range = rangeOnStops(
            rangeWithin(
                isRange(stated) ? stated : DEFAULT_RANGE,
                levels.map(({ level }) => level),
            ),
            levels,
        );
        return { range, levels };
    };
    // Per preset the tab reads, the narrowest level, presets read last, whose first statement switching it says on.
    const switchesOf = async (context: ViewContext, owner: ChatOwner | null, levels: PresentLevel[]) => {
        const stops = levels.filter(({ level }) => level !== 'default' && !isPresetLevel(level)).reverse();
        const read = levels.filter(({ level, on }) => isPresetLevel(level) && on === true);
        const narrowFirst = [...stops, ...read].map(({ level }) => level);
        const lists = await Promise.all(narrowFirst.map((level) => ports.statements(context, owner, level)));
        const switches: SettingsView['switches'] = {};
        for (const { level, on } of levels) {
            if (!isPresetLevel(level) || on !== true) continue;
            const aspect = `on:${level}`;
            const at = narrowFirst.findIndex(
                (by, index) =>
                    by !== level && lists[index]?.find((statement) => statement.aspect === aspect)?.value === true,
            );
            const by = narrowFirst[at];
            if (by !== undefined) switches[level] = by;
        }
        return switches;
    };
    // Stored range, clamped to levels the tab has, its narrow end off presets.
    const tabRange = async (context: ViewContext): Promise<LevelRange> => (await presentRange(context)).range;
    // The tab's range narrowed or widened to end at `level`; a rejection reason if the tab lacks `level`.
    const rangeTo = async (context: ViewContext, level: Level): Promise<LevelRange | string> => {
        const { range, levels } = await presentRange(context);
        const present = levels.map((each) => each.level);
        if (!present.includes(level)) return `This tab has no “${levelName(level)}” level.`;
        return positionOf(range.from, present) <= positionOf(level, present)
            ? { from: range.from, to: level }
            : { from: level, to: level };
    };

    const read = async (context: ViewContext): Promise<SettingsView> => {
        const owner = await ownerOf(context);
        const { range, levels } = await presentRange(context);
        const [settingsView, whole, places, statements, switches] = await Promise.all([
            ports.view(context, owner, range),
            ports.view(context, owner, FULL_RANGE),
            ports.places(context, owner),
            range.to === 'default' ? null : ports.statements(context, owner, range.to),
            switchesOf(context, owner, levels),
        ]);
        const values: SettingsView['values'] = {};
        const sources: SettingsView['sources'] = {};
        const defaults = ports.defaults();
        // Place members a field draws; others no page shows.
        const drawn = Object.values(places.members)
            .flat()
            .filter((name) => fieldOfSetting(name) !== undefined);
        for (const name of new Set([...FIELDS.map((field) => field.setting), ...drawn])) {
            values[name] = settingsView.values[name] ?? defaults[name];
            const level = settingsView.valueSources[name];
            if (level !== undefined && isSource(level)) sources[name] = level;
        }
        const counts: SettingsView['counts'] = {};
        for (const field of FIELDS) {
            const level = whole.valueSources[field.setting];
            if (level !== undefined && isSource(level)) counts[level] = (counts[level] ?? 0) + 1;
        }
        return {
            levels,
            places: places.members,
            touches: places.touching,
            switches,
            cycles: places.cycles,
            statements,
            range,
            values,
            sources,
            counts,
            ranges: rangesFor(
                settingsView.settings,
                (source) => ports.models(context.user, source),
                settingsView.connection ?? NO_CONNECTION,
            ),
            api: {
                main: (settingsView.connection ?? NO_CONNECTION).api,
                source: (settingsView.connection ?? NO_CONNECTION).source,
                textgen: (settingsView.connection ?? NO_CONNECTION).textType,
                backend: (settingsView.connection ?? NO_CONNECTION).backend,
                mode: (settingsView.connection ?? NO_CONNECTION).mode,
            },
            samplerSelects: samplerSelectsOf(settingsView.settings),
            held: ports.held(settingsView.settings),
        };
    };

    const changed: ActionResult = { changed: [VIEW] };
    const written = (refused: string | null): ActionResult => (refused === null ? changed : { rejected: refused });
    // Statement edits can switch presets and move settings between places, so `followRange` views change too.
    const restated = (refused: string | null): ActionResult =>
        refused === null ? { changed: [VIEW, ...followRange] } : { rejected: refused };

    const feature = defineFeature({
        schemas: actions,
        views: { [VIEW]: read },
        followChat: [VIEW],
        actions: {
            'settings.set': async (context, { setting, level, value }) => {
                const field = fieldOfSetting(setting);
                if (!field) return { rejected: 'There is no such setting.' };
                const owner = await ownerOf(context);
                const range = await rangeTo(context, level);
                if (typeof range === 'string') return { rejected: range };
                const settingsView = await ports.view(context, owner, range);
                const ranges = rangesFor(
                    settingsView.settings,
                    (source) => ports.models(context.user, source),
                    settingsView.connection ?? NO_CONNECTION,
                );
                const error = errorOf(
                    field,
                    value,
                    ranges[field.id] ?? { min: field.min, max: field.max, step: field.step },
                );
                if (error !== null) return { rejected: error };
                if (
                    field.id === 'mirostat_mode_textgenerationwebui' &&
                    value === 1 &&
                    MINUS_ONE_BACKENDS.includes((settingsView.connection ?? NO_CONNECTION).textType)
                )
                    return { rejected: 'Mirostat mode 1 isn’t available on this backend.' };
                const entries: [string, unknown][] = [[setting, value]];
                if (field.excludes !== undefined && value !== 0) entries.push([field.excludes, 0]);
                return written(await ports.write(context, owner, range, entries));
            },
            'settings.unset': async (context, { setting, level }) => {
                if (!fieldOfSetting(setting)) return { rejected: 'There is no such setting.' };
                if (level === 'default') return { rejected: 'Defaults can’t be removed.' };
                const range = await rangeTo(context, level);
                if (typeof range === 'string') return { rejected: range };
                return written(await ports.write(context, await ownerOf(context), range, [[setting, undefined]]));
            },
            'settings.reset': async (context, { setting, level }) => {
                if (!fieldOfSetting(setting)) return { rejected: 'There is no such setting.' };
                if (level === 'default') return { rejected: 'Already at the default.' };
                const range = await rangeTo(context, level);
                if (typeof range === 'string') return { rejected: range };
                return written(
                    await ports.write(context, await ownerOf(context), range, [
                        [setting, structuredClone(ports.defaults()[setting])],
                    ]),
                );
            },
            'settings.fitContext': async (context, { size }) => {
                const owner = await ownerOf(context);
                const range = await tabRange(context);
                if (range.to === 'default') return { rejected: 'Defaults can’t be changed.' };
                if (size > LIMITS.context.unlocked.max)
                    return { rejected: `Context size can’t exceed ${LIMITS.context.unlocked.max}.` };
                const entries: [string, unknown][] = [['max_context', size]];
                if (size > LIMITS.context.locked.max) entries.push(['power_user.max_context_unlocked', true]);
                return written(await ports.write(context, owner, range, entries));
            },
            'settings.neutralize': async (context) => {
                const owner = await ownerOf(context);
                const range = await tabRange(context);
                if (range.to === 'default') return { rejected: 'Defaults can’t be changed.' };
                const settingsView = await ports.view(context, owner, range);
                const backend = (settingsView.connection ?? NO_CONNECTION).textType;
                if (backend === '') return { rejected: NO_BACKEND };
                const neutral = neutralOf(backend);
                const entries = Object.entries(neutral).map(([key, value]): [string, unknown] => [
                    `textgenerationwebui_settings.${key}`,
                    value,
                ]);
                return written(await ports.write(context, owner, range, entries));
            },
            'settings.samplers': async (context, change) => {
                const owner = await ownerOf(context);
                const range = await tabRange(context);
                const own = await ports.view(context, owner, range);
                const backend = change.backend ?? (own.connection ?? NO_CONNECTION).textType;
                if (backend === '') return { rejected: NO_BACKEND };
                const selects = samplerSelectsOf(own.settings);
                const now = selects[backend] ?? { manual: false, visible: [] };
                selects[backend] = { manual: change.manual ?? now.manual, visible: change.visible ?? now.visible };
                return written(await ports.write(context, owner, range, [[SAMPLER_SELECT, selects]]));
            },
            'settings.samplers.reset': async (context, { backend }) => {
                const owner = await ownerOf(context);
                const range = await tabRange(context);
                const own = await ports.view(context, owner, range);
                const selects = samplerSelectsOf(own.settings);
                const of = backend ?? (own.connection ?? NO_CONNECTION).textType;
                if (of === '') return { rejected: NO_BACKEND };
                delete selects[of];
                return written(await ports.write(context, owner, range, [[SAMPLER_SELECT, selects]]));
            },
            // Migrates selections from the page's local storage into the user level; existing backends are kept.
            'settings.samplers.import': async (context, byBackend) => {
                const own = await ports.view(context, null, USER_RANGE);
                const selects = samplerSelectsOf(own.settings);
                let taken = false;
                for (const [backend, select] of Object.entries(byBackend)) {
                    if (selects[backend]) continue;
                    selects[backend] = {
                        manual: select.manual,
                        visible: select.visible.filter((name) => SAMPLER_NAMES.includes(name)),
                    };
                    taken = true;
                }
                return taken
                    ? written(await ports.write(context, null, USER_RANGE, [[SAMPLER_SELECT, selects]]))
                    : changed;
            },
            'settings.statements.move': async (context, { from, to, saw, level }) => {
                const at = level ?? (await tabRange(context)).to;
                if (at === 'default') return { rejected: 'Defaults can’t be changed.' };
                return restated(
                    await ports.editStatements(context, await ownerOf(context), at, {
                        list: { move: { from, to, saw } },
                    }),
                );
            },
            'settings.statements.remove': async (context, { at: index, saw, level }) => {
                const at = level ?? (await tabRange(context)).to;
                if (at === 'default') return { rejected: 'Defaults can’t be changed.' };
                return restated(
                    await ports.editStatements(context, await ownerOf(context), at, {
                        list: { remove: { at: index, saw } },
                    }),
                );
            },
            'settings.statements.add': async (context, { statement, level }) => {
                const at = level ?? (await tabRange(context)).to;
                if (at === 'default') return { rejected: 'Defaults can’t be changed.' };
                const owner = await ownerOf(context);
                const error = await statementError(statement, () => ports.covered(context, owner, statement.set));
                if (error !== null) return { rejected: error };
                return restated(await ports.editStatements(context, owner, at, { put: [statement] }));
            },
            'settings.switch': async (context, { level, on }) => {
                const range = await tabRange(context);
                if (range.to === 'default') return { rejected: 'Defaults can’t be changed.' };
                const refused = await ports.switchPreset(
                    context,
                    await ownerOf(context),
                    range,
                    level.slice('preset:'.length),
                    on,
                );
                return refused === null ? { changed: [VIEW, ...followRange] } : { rejected: refused };
            },
            'settings.range': async (context, range) => {
                const present = await ports.levels(context, await ownerOf(context));
                const missing = [range.from, range.to].find((end) => !present.some(({ level }) => level === end));
                if (missing !== undefined) return { rejected: `This tab has no “${levelName(missing)}” level.` };
                const levels = present.map(({ level }) => level);
                if (positionOf(range.from, levels) > positionOf(range.to, levels))
                    return { rejected: 'The range must go from a broader level to a narrower one.' };
                await ports.setViewState(context, RANGE_STATE, range);
                return { changed: [VIEW, ...followRange] };
            },
        },
    });
    return Object.assign(feature, { tabRange });
}
