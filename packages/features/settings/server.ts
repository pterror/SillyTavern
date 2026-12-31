import {
    FIELDS,
    LIVE_VIEW,
    APPLIED_VIEW,
    VIEW,
    DEFAULT_RANGE,
    FULL_RANGE,
    isLevel,
    isPresetLevel,
    SERVICE_OWN,
    labelOfBackend,
    lastUsedWith,
    LIMITS,
    SAMPLER_NAMES,
    actions,
    fieldOfSetting,
    isEditable,
    rangeOf,
    rangeWithin,
    errorOf,
    pageFieldOf,
    positionOf,
} from './protocol.ts';
import type {
    ConnectionStatus,
    Cycle,
    Field,
    HeldSettings,
    Level,
    LevelRange,
    LiveView,
    PageTag,
    PickList,
    PickOption,
    Predicate,
    PresentLevel,
    Range,
    SamplerSelect,
    SettingsView,
    AppliedView,
    Statement,
} from './protocol.ts';
import { SETTINGS } from './settings-index.js';
import type { Source } from './settings-index.js';
import { isApplied } from './applied.ts';
import { rangeOnStops } from './sources.ts';
import { layoutProblem, missingPlaces } from './prompt-layout.ts';
import { applyingLevelOf, levelName } from '@st/protocol/levels';
import { defineFeature } from '@st/server-ui';
import type { ActionResult, ChatRef, User, ViewContext } from '@st/server-ui';
import {
    LIMITED,
    MINUS_ONE_BACKENDS,
    NO_CONNECTION,
    contextCapOf,
    limitsOfConnection,
    serverContextOf,
} from './model-limits.ts';
import type { LimitedConnection, ModelLists, ModelRecord } from './model-limits.ts';

const TYPE = 'connection/type';
const LAST_USED = 'connection/last_used';
const SECRET = 'connection/secret';

const USER_RANGE: LevelRange = { from: 'default', to: 'user' };
const APPLIED: readonly string[] = Object.keys(SETTINGS).filter(isApplied);

export { isApplied };

export type Ports = {
    // The cascade reads the tab's own levels (tab, device, point) from `context` in addition to `character`'s. `settings`
    // and `sources` are in upstream's format, by page path; `values` and `valueSources` are by setting name.
    view(
        context: ViewContext,
        character: string | null,
        range: LevelRange,
    ): Promise<{
        settings: Record<string, unknown>;
        sources: Record<string, string>;
        values: Record<string, unknown>;
        valueSources: Record<string, string>;
        connection?: LimitedConnection;
    }>;
    // Broadest first.
    levels(context: ViewContext, character: string | null): Promise<PresentLevel[]>;
    // Writes each entry at the range's top level, else at the nearest narrower level in the range that holds it.
    // Writes nothing if some entry has no such level. Resolves to a rejection reason, or null on success.
    write(
        context: ViewContext,
        character: string | null,
        range: LevelRange,
        entries: [settingOrPath: string, value: unknown][],
    ): Promise<string | null>;
    // Switches preset `key` at the range's top level. One switched on that states a connection type also replaces what the
    // level states of SERVICE_OWN, kept in `connection/last_used`. Resolves to a rejection reason, or null on success.
    switchPreset(
        context: ViewContext,
        character: string | null,
        range: LevelRange,
        key: string,
        on: boolean,
    ): Promise<string | null>;
    // Makes a preset. Refused if there is one of that name.
    createPreset(
        user: User,
        name: string,
        settings: Record<string, unknown>,
    ): Promise<{ key: string } | { refused: string }>;
    // Extracts from `view`'s `settings` the parts the page holds outside the panel fields.
    held(settings: Record<string, unknown>): HeldSettings;
    // Id of the character whose settings the tab reads: the only one present where it is.
    characterOf(context: ViewContext): Promise<string | null>;
    models(user: User, source: string): readonly ModelRecord[];
    // By setting name; settings missing have no default of the app's own.
    defaults(): Record<string, unknown>;
    // Per place in PLACES: `members`, settings matched under the tab's resolved metadata (settings-index.js order).
    // `touching`: per level, the places it has statements about. `cycles`: settings whose resolution doesn't converge.
    places(
        context: ViewContext,
        character: string | null,
    ): Promise<{ members: Record<string, string[]>; touching: Record<string, string[]>; cycles: Cycle[] }>;
    // Settings matching `set` under the tab's resolved metadata.
    covered(context: ViewContext, character: string | null, set: Predicate): Promise<string[]>;
    // Statements at `level`, in the order edits address them; null if the tab lacks the level.
    statements(context: ViewContext, character: string | null, level: Level): Promise<Statement[] | null>;
    // `list`: move or remove one statement; rejected unless the statement at the index still equals `saw`. `put`:
    // prepend statements. Resolves to a rejection reason, or null on success.
    editStatements(
        context: ViewContext,
        character: string | null,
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

// The tab's settings at its range (by setting name, defaults included), as pick sources and the status check read them.
// `force`: the user asked for a fresh check (`settings.live.recheck` with `force`); sources skip their own caches.
export type LiveContext = {
    context: ViewContext;
    character: string | null;
    values: Record<string, unknown>;
    force: boolean;
};

// Where a `pick` (settings-index.d.ts `Source`) gets its options. `field`: the pick's page field (`slot` and the like).
export type PickSource = {
    // Equal keys give equal options: they are fetched again only when the key changes.
    key(at: LiveContext, field: Field): string;
    // Rejects when the options can't be had; none are listed then, and the next read asks again.
    options(at: LiveContext, field: Field): Promise<readonly PickOption[]>;
    // Typed values are secrets: drawn masked and never matched against options.
    secret?: true;
    // Saves typed `value` as a new option: the value to set, or a rejection reason.
    create?(at: LiveContext, value: string, field: Field): Promise<{ value: string } | { rejected: string }>;
    // Resolve to a rejection reason, or null on success.
    rename?(at: LiveContext, value: string, label: string, field: Field): Promise<string | null>;
    remove?(at: LiveContext, value: string, field: Field): Promise<string | null>;
};

// The connection's status check, shown on page tag `tag`'s page. Equal keys give equal results, except that a
// `failed` one is checked again on the next read.
export type StatusCheck = {
    tag: PageTag;
    key(at: LiveContext): string;
    run(at: LiveContext): Promise<Exclude<ConnectionStatus, { state: 'checking' }>>;
};

export type LiveOptions = {
    sources?: Partial<Record<Source, PickSource>>;
    status?: StatusCheck;
    // How long a read of LIVE_VIEW waits for the settings to settle before it fetches, in ms. A later read of the same
    // tab supersedes it.
    settleMs?: number;
};

// Results kept per user.
const KEPT = 128;

// `failed`: shown to this read, not kept for the next.
type Fetched = { value: unknown; failed: boolean };

const RANGE_STATE = 'settings_panel/range';

const isRange = (value: unknown): value is LevelRange =>
    typeof value === 'object' &&
    value !== null &&
    isLevel((value as LevelRange).from) &&
    isLevel((value as LevelRange).to);

// By setting name, as `values` is.
function rangesFor(values: Record<string, unknown>, models: ModelLists, connection: LimitedConnection) {
    const ranges: Record<string, Range> = {};
    const unlocked = values['max_context_unlocked'] === true;
    for (const field of LIMITED) ranges[field.setting] = rangeOf(field, unlocked);
    const server = serverContextOf(values, models, connection);
    const cap = contextCapOf(models, connection);
    const context = ranges['max_context'];
    if (server !== null) ranges['max_context'] = { min: server, max: server, step: 1 };
    else if (cap !== null && context !== undefined)
        ranges['max_context'] = { ...context, max: Math.min(context.max ?? cap, cap) };
    const limits = limitsOfConnection(connection, values['chat/max_context_unlocked'] === true, models);
    ranges['chat/openai_max_context'] = { min: 512, max: limits.context, step: 1 };
    ranges['chat/temperature'] = { min: 0, max: limits.temperature, step: 0.01 };
    ranges['chat/frequency_penalty'] = { ...limits.penalties, step: 0.01 };
    ranges['chat/presence_penalty'] = { ...limits.penalties, step: 0.01 };
    const minusOne = MINUS_ONE_BACKENDS.includes(connection.textType);
    ranges['text/top_k'] = { min: minusOne ? -1 : 0, max: 500, step: 1 };
    ranges['text/mirostat_mode'] = { min: 0, max: 2, step: minusOne ? 2 : 1 };
    return ranges;
}

const SAMPLER_SELECT = 'sampler_select';

const NO_BACKEND = 'No text completion backend is in use.';

// By setting name.
function neutralOf(backend: string): Record<string, unknown> {
    return {
        'text/temp': 1,
        'text/top_k': MINUS_ONE_BACKENDS.includes(backend) ? -1 : 0,
        'text/top_p': 1,
        'text/min_p': 0,
        'text/rep_pen': 1,
        'text/rep_pen_range': 0,
        'text/rep_pen_decay': 0,
        'text/dynatemp': false,
        'text/seed': -1,
        'text/ban_eos_token': false,
        'text/do_sample': true,
        'text/add_bos_token': true,
        'text/temperature_last': true,
        'text/skip_special_tokens': true,
        'text/include_reasoning': true,
        'text/top_a': 0,
        'text/mirostat_mode': 0,
        'text/mirostat_tau': 5,
        'text/mirostat_eta': 0.1,
        'text/tfs': 1,
        'text/epsilon_cutoff': 0,
        'text/eta_cutoff': 0,
        'text/encoder_rep_pen': 1,
        'text/freq_pen': 0,
        'text/presence_pen': 0,
        'text/skew': 0,
        'text/no_repeat_ngram_size': 0,
        'text/speculative_ngram': false,
        'text/min_length': 0,
        'text/num_beams': 1,
        'text/length_penalty': 1,
        'text/penalty_alpha': 0,
        'text/typical_p': 1,
        'text/guidance_scale': 1,
        'text/smoothing_factor': 0,
        'text/smoothing_curve': 1,
        'text/dry_allowed_length': 2,
        'text/dry_multiplier': 0,
        'text/dry_base': 1.75,
        'text/dry_penalty_last_n': 0,
        'text/xtc_threshold': 0.1,
        'text/xtc_probability': 0,
        'text/nsigma': 0,
        'text/min_keep': 0,
        'text/adaptive_target': -0.01,
        'text/adaptive_decay': 0.9,
    };
}

function samplerSelectsOf(values: Record<string, unknown>): Record<string, SamplerSelect> {
    const stored = values[SAMPLER_SELECT];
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
        if (name === 'prompt/layout') {
            const problem = layoutProblem(value);
            if (problem !== null) return problem;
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
export function settingsFeature(
    ports: Ports,
    { followRange = [], sources = {}, status, settleMs = 500 }: { followRange?: string[] } & LiveOptions = {},
) {
    const presentRange = async (context: ViewContext) => {
        const [stated, levels] = await Promise.all([
            ports.viewState(context, RANGE_STATE),
            ports.characterOf(context).then((character) => ports.levels(context, character)),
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
    const switchesOf = async (context: ViewContext, character: string | null, levels: PresentLevel[]) => {
        const stops = levels.filter(({ level }) => level !== 'default' && !isPresetLevel(level)).reverse();
        const read = levels.filter(({ level, on }) => isPresetLevel(level) && on === true);
        const narrowFirst = [...stops, ...read].map(({ level }) => level);
        const lists = await Promise.all(narrowFirst.map((level) => ports.statements(context, character, level)));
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
    // Stored range, clamped to levels the tab has, its narrow end off presets that aren't applied.
    const tabRange = async (context: ViewContext): Promise<LevelRange> => (await presentRange(context)).range;
    // The tab's range ending at the level presets are applied at.
    const applyRange = async (context: ViewContext): Promise<LevelRange> => {
        const { range, levels } = await presentRange(context);
        if (!isPresetLevel(range.to)) return range;
        const switches = await switchesOf(context, await ports.characterOf(context), levels);
        return { ...range, to: applyingLevelOf(range.to, switches) as Level };
    };
    // The tab's range narrowed or widened to end at `level`; a rejection reason if the tab lacks `level`.
    const rangeTo = async (context: ViewContext, level: Level): Promise<LevelRange | string> => {
        const { range, levels } = await presentRange(context);
        const present = levels.map((each) => each.level);
        if (!present.includes(level)) return `This tab has no “${levelName(level)}” level.`;
        return positionOf(range.from, present) <= positionOf(level, present)
            ? { from: range.from, to: level }
            : { from: level, to: level };
    };

    const readApplied = async (context: ViewContext): Promise<AppliedView> => {
        const { values } = await ports.view(context, await ports.characterOf(context), FULL_RANGE);
        const resolved: Record<string, unknown> = { ...ports.defaults(), ...values };
        return Object.fromEntries(
            APPLIED.filter((name) => resolved[name] !== undefined).map((name) => [name, resolved[name]]),
        );
    };

    const read = async (context: ViewContext): Promise<SettingsView> => {
        const character = await ports.characterOf(context);
        const { range, levels } = await presentRange(context);
        const [settingsView, whole, places, statements, switches] = await Promise.all([
            ports.view(context, character, range),
            ports.view(context, character, FULL_RANGE),
            ports.places(context, character),
            range.to === 'default' ? null : ports.statements(context, character, range.to),
            switchesOf(context, character, levels),
        ]);
        const values: SettingsView['values'] = {};
        const sources: SettingsView['sources'] = {};
        const defaults = ports.defaults();
        for (const name of Object.keys(SETTINGS).filter(isEditable)) {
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
                settingsView.values,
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
            samplerSelects: samplerSelectsOf(settingsView.values),
            withoutPlace: missingPlaces(whole.values['prompt/layout'] ?? defaults['prompt/layout']),
            held: ports.held(settingsView.settings),
        };
    };

    // Per user, results by job key; a pending fetch keeps its promise so reads share it. A failed fetch isn't kept, so
    // the next read tries again.
    const results = new Map<string, Map<string, { value?: unknown; pending?: Promise<Fetched> }>>();
    // Users who asked for a forced recheck that no read has done yet.
    const forced = new Set<string>();
    // Per tab session, the number of its latest LIVE_VIEW read.
    const reads = new Map<string, number>();
    const resultsOf = (user: User) => {
        let kept = results.get(user.handle);
        if (kept === undefined) results.set(user.handle, (kept = new Map()));
        return kept;
    };
    const fetched = (user: User, key: string, run: () => Promise<Fetched>): Promise<Fetched> => {
        const kept = resultsOf(user);
        const entry = kept.get(key);
        if (entry !== undefined) return entry.pending ?? Promise.resolve({ value: entry.value, failed: false });
        const fresh: { value?: unknown; pending?: Promise<Fetched> } = {};
        fresh.pending = run().then((done) => {
            if (done.failed) kept.delete(key);
            else fresh.value = done.value;
            delete fresh.pending;
            return done;
        });
        kept.set(key, fresh);
        if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
        return fresh.pending;
    };
    const failure = (error: unknown) => (error instanceof Error ? error.message : String(error));
    const liveAt = async (
        context: ViewContext,
        range: LevelRange,
    ): Promise<LiveContext & { view: SettingsView['api'] }> => {
        const character = await ports.characterOf(context);
        const settingsView = await ports.view(context, character, range);
        const connection = settingsView.connection ?? NO_CONNECTION;
        return {
            context,
            character,
            values: { ...ports.defaults(), ...settingsView.values },
            force: false,
            view: {
                main: connection.api,
                source: connection.source,
                textgen: connection.textType,
                backend: connection.backend,
                mode: connection.mode,
            },
        };
    };
    // SERVICE_OWN for connection type `type`: from `own`, else its defaults with its key, if exactly one is saved.
    const serviceOwn = async (
        context: ViewContext,
        character: LiveContext['character'],
        all: Record<string, unknown>,
        type: string,
        own: Record<string, unknown>,
    ): Promise<Record<string, unknown>> => {
        const next = Object.fromEntries(SERVICE_OWN.map((name) => [name, own[name] ?? SETTINGS[name]?.default]));
        const field = pageFieldOf(SECRET);
        if (own[SECRET] === undefined && field !== undefined && sources.secrets !== undefined) {
            const at = { context, character, values: { ...all, ...next, [TYPE]: type }, force: false };
            const saved = await sources.secrets.options(at, field);
            if (saved.length === 1) next[SECRET] = saved[0]!.value;
        }
        return next;
    };
    // What choosing connection type `type` writes besides it, where `values` are the settings before: the type's own
    // settings as they were when it was last in use, else as `serviceOwn` starts it.
    const serviceEntries = async (
        context: ViewContext,
        character: LiveContext['character'],
        values: Record<string, unknown>,
        type: string,
    ): Promise<[string, unknown][]> => {
        const all: Record<string, unknown> = { ...ports.defaults(), ...values };
        if (all[TYPE] === type) return [];
        const lastUsed = lastUsedWith(all);
        const next = await serviceOwn(context, character, all, type, lastUsed[type] ?? {});
        return [...Object.entries(next), [LAST_USED, lastUsed]];
    };
    // Shown picks whose source the app has, by setting name.
    const picksOf = (api: SettingsView['api']): { name: string; from: Source; source: PickSource; field: Field }[] =>
        Object.keys(SETTINGS).flatMap((name) => {
            const field = pageFieldOf(name);
            const from = field?.source;
            const source = from === undefined ? undefined : sources[from];
            if (field === undefined || from === undefined || source === undefined) return [];
            if (field.mode !== undefined && field.mode !== api.mode) return [];
            if (field.backends !== undefined && (api.backend === '' || !field.backends.includes(api.backend)))
                return [];
            return [{ name, from, source, field }];
        });

    async function* readLive(context: ViewContext): AsyncGenerator<LiveView> {
        const read = (reads.get(context.session) ?? 0) + 1;
        reads.set(context.session, read);
        const at = await liveAt(context, await tabRange(context));
        // The connection is checked as the tab uses it, whatever part of its levels the page shows.
        const inUse = await liveAt(context, FULL_RANGE);
        const kept = resultsOf(context.user);
        const jobs: { key: string; run: () => Promise<Fetched> }[] = [];
        // This read's results, failed ones included.
        const done = new Map<string, unknown>();
        const resultOf = (key: string) => (done.has(key) ? done.get(key) : kept.get(key)?.value);
        const statusKey = status === undefined ? '' : `status\u0000${status.key(inUse)}`;
        if (status !== undefined)
            jobs.push({
                key: statusKey,
                run: () =>
                    status.run(inUse).then(
                        (value) => ({ value, failed: value.state === 'failed' }),
                        (error: unknown) => ({ value: { state: 'failed', error: failure(error) }, failed: true }),
                    ),
            });
        const picks = picksOf(at.view).map(({ name, from, source, field }) => {
            const key = `${from}\u0000${name}\u0000${source.key(at, field)}`;
            jobs.push({
                key,
                run: () =>
                    source.options(at, field).then(
                        (options) => ({ value: { options }, failed: false }),
                        (error: unknown) => ({ value: { options: [], failed: failure(error) }, failed: true }),
                    ),
            });
            return { name, source, key };
        });
        const view = (): LiveView => ({
            picks: Object.fromEntries(
                picks.map(({ name, source, key }) => [
                    name,
                    {
                        options: null,
                        ...(resultOf(key) as Pick<PickList, 'options' | 'failed'> | undefined),
                        edits: source.create !== undefined,
                        secret: source.secret === true,
                    },
                ]),
            ),
            status:
                status === undefined
                    ? null
                    : {
                          tag: status.tag,
                          status: (resultOf(statusKey) as ConnectionStatus | undefined) ?? { state: 'checking' },
                      },
        });
        yield view();
        const missing = jobs.filter(({ key }) => !Object.hasOwn(kept.get(key) ?? {}, 'value'));
        if (missing.length === 0) return;
        await new Promise((resolve) => setTimeout(resolve, settleMs));
        if (reads.get(context.session) !== read) return;
        at.force = forced.delete(context.user.handle);
        inUse.force = at.force;
        const pending = new Map(
            missing.map(({ key, run }) => [
                key,
                fetched(context.user, key, run).then((result) => {
                    done.set(key, result.value);
                    return key;
                }),
            ]),
        );
        while (pending.size > 0) {
            pending.delete(await Promise.race(pending.values()));
            yield view();
        }
    }

    // The pick field and source of `setting`; a rejection reason if it isn't a pick whose source the app has.
    const pickOf = (setting: string): { field: Field; source: PickSource } | string => {
        const field = pageFieldOf(setting);
        const source = field?.kind === 'pick' && field.source !== undefined ? sources[field.source] : undefined;
        return field === undefined || source === undefined ? 'There is no such list.' : { field, source };
    };
    const edited = (context: ViewContext, refused: string | null): ActionResult => {
        if (refused !== null) return { rejected: refused };
        results.delete(context.user.handle);
        return { changed: [VIEW, LIVE_VIEW] };
    };

    // The views a write of `settings` changes: APPLIED_VIEW only if it holds one of them; 'any': the write may
    // change any setting's value (statements, presets switched, the range).
    const changedBy = (settings: readonly string[] | 'any', more: readonly string[] = []): ActionResult => ({
        changed: [VIEW, LIVE_VIEW, ...(settings === 'any' || settings.some(isApplied) ? [APPLIED_VIEW] : []), ...more],
    });
    const written =
        (settings: readonly string[]) =>
        (refused: string | null): ActionResult =>
            refused === null ? changedBy(settings) : { rejected: refused };
    // Statement edits can switch presets and move settings between places, so `followRange` views change too.
    const restated =
        (settings: readonly string[] | 'any') =>
        (refused: string | null): ActionResult =>
            refused === null ? changedBy(settings, followRange) : { rejected: refused };
    // The settings whose values an edit of `statement` (adding, moving or removing it) can change: switching a level
    // on or off can change any; other aspects only the covered ones.
    const changesOf = async (context: ViewContext, character: string | null, statement: Statement) =>
        statement.aspect.startsWith('on:') ? 'any' : await ports.covered(context, character, statement.set);
    // A write at a preset's level restates the preset, which `followRange` views (the presets list) read.
    const writtenAt = (level: Level, settings: readonly string[]) =>
        isPresetLevel(level)
            ? (refused: string | null): ActionResult =>
                  refused === null ? changedBy(settings, followRange) : { rejected: refused }
            : written(settings);

    const feature = defineFeature({
        schemas: actions,
        saves: {
            'settings.newConnection': 'steps',
            'settings.pick.create': 'steps',
            'settings.pick.rename': 'steps',
            'settings.pick.remove': 'steps',
        },
        views: { [VIEW]: read, [LIVE_VIEW]: readLive, [APPLIED_VIEW]: readApplied },
        followChat: [VIEW, LIVE_VIEW, APPLIED_VIEW],
        actions: {
            'settings.set': async (context, { setting, level, value }) => {
                const field = fieldOfSetting(setting);
                if (!field && !isEditable(setting)) return { rejected: 'There is no such setting.' };
                const character = await ports.characterOf(context);
                const range = await rangeTo(context, level);
                if (typeof range === 'string') return { rejected: range };
                const settingsView = await ports.view(context, character, range);
                const ranges = rangesFor(
                    settingsView.values,
                    (source) => ports.models(context.user, source),
                    settingsView.connection ?? NO_CONNECTION,
                );
                const error = field
                    ? errorOf(
                          field,
                          value,
                          ranges[field.setting] ?? { min: field.min, max: field.max, step: field.step },
                      )
                    : valueError([setting], value);
                if (error !== null) return { rejected: error };
                if (
                    setting === 'text/mirostat_mode' &&
                    value === 1 &&
                    MINUS_ONE_BACKENDS.includes((settingsView.connection ?? NO_CONNECTION).textType)
                )
                    return { rejected: 'Mirostat mode 1 isn’t available on this backend.' };
                const entries: [string, unknown][] = [[setting, value]];
                if (field?.excludes !== undefined && value !== 0) entries.push([field.excludes, 0]);
                if (setting === TYPE)
                    entries.push(...(await serviceEntries(context, character, settingsView.values, String(value))));
                return writtenAt(
                    level,
                    entries.map(([name]) => name),
                )(await ports.write(context, character, range, entries));
            },
            'settings.unset': async (context, { setting, level }) => {
                if (!isEditable(setting)) return { rejected: 'There is no such setting.' };
                if (level === 'default') return { rejected: 'Defaults can’t be removed.' };
                const range = await rangeTo(context, level);
                if (typeof range === 'string') return { rejected: range };
                // Without its type, a level's address, key and model would go to whatever service a broader level names.
                const names = setting === TYPE ? [TYPE, ...SERVICE_OWN] : [setting];
                return writtenAt(
                    level,
                    names,
                )(
                    await ports.write(
                        context,
                        await ports.characterOf(context),
                        range,
                        names.map((name) => [name, undefined]),
                    ),
                );
            },
            'settings.reset': async (context, { setting, level }) => {
                if (!isEditable(setting)) return { rejected: 'There is no such setting.' };
                if (level === 'default') return { rejected: 'Already at the default.' };
                const range = await rangeTo(context, level);
                if (typeof range === 'string') return { rejected: range };
                return writtenAt(level, [setting])(
                    await ports.write(context, await ports.characterOf(context), range, [
                        [setting, structuredClone(ports.defaults()[setting])],
                    ]),
                );
            },
            'settings.fitContext': async (context, { size }) => {
                const character = await ports.characterOf(context);
                const range = await tabRange(context);
                if (range.to === 'default') return { rejected: 'Defaults can’t be changed.' };
                if (size > LIMITS.context.unlocked.max)
                    return { rejected: `Context size can’t exceed ${LIMITS.context.unlocked.max}.` };
                const entries: [string, unknown][] = [['max_context', size]];
                if (size > LIMITS.context.locked.max) entries.push(['max_context_unlocked', true]);
                return written(entries.map(([name]) => name))(await ports.write(context, character, range, entries));
            },
            'settings.neutralize': async (context) => {
                const character = await ports.characterOf(context);
                const range = await tabRange(context);
                if (range.to === 'default') return { rejected: 'Defaults can’t be changed.' };
                const settingsView = await ports.view(context, character, range);
                const backend = (settingsView.connection ?? NO_CONNECTION).textType;
                if (backend === '') return { rejected: NO_BACKEND };
                const entries = Object.entries(neutralOf(backend));
                return written(entries.map(([name]) => name))(await ports.write(context, character, range, entries));
            },
            'settings.samplers': async (context, change) => {
                const character = await ports.characterOf(context);
                const range = await tabRange(context);
                const own = await ports.view(context, character, range);
                const backend = change.backend ?? (own.connection ?? NO_CONNECTION).textType;
                if (backend === '') return { rejected: NO_BACKEND };
                const selects = samplerSelectsOf(own.values);
                const now = selects[backend] ?? { manual: false, visible: [] };
                selects[backend] = { manual: change.manual ?? now.manual, visible: change.visible ?? now.visible };
                return written([SAMPLER_SELECT])(
                    await ports.write(context, character, range, [[SAMPLER_SELECT, selects]]),
                );
            },
            'settings.samplers.reset': async (context, { backend }) => {
                const character = await ports.characterOf(context);
                const range = await tabRange(context);
                const own = await ports.view(context, character, range);
                const selects = samplerSelectsOf(own.values);
                const of = backend ?? (own.connection ?? NO_CONNECTION).textType;
                if (of === '') return { rejected: NO_BACKEND };
                delete selects[of];
                return written([SAMPLER_SELECT])(
                    await ports.write(context, character, range, [[SAMPLER_SELECT, selects]]),
                );
            },
            // Migrates selections from the page's local storage into the user level; existing backends are kept.
            'settings.samplers.import': async (context, byBackend) => {
                const own = await ports.view(context, null, USER_RANGE);
                const selects = samplerSelectsOf(own.values);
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
                    ? written([SAMPLER_SELECT])(
                          await ports.write(context, null, USER_RANGE, [[SAMPLER_SELECT, selects]]),
                      )
                    : changedBy([SAMPLER_SELECT]);
            },
            'settings.statements.move': async (context, { from, to, saw, level }) => {
                const at = level ?? (await tabRange(context)).to;
                if (at === 'default') return { rejected: 'Defaults can’t be changed.' };
                const character = await ports.characterOf(context);
                return restated(await changesOf(context, character, saw))(
                    await ports.editStatements(context, character, at, {
                        list: { move: { from, to, saw } },
                    }),
                );
            },
            'settings.statements.remove': async (context, { at: index, saw, level }) => {
                const at = level ?? (await tabRange(context)).to;
                if (at === 'default') return { rejected: 'Defaults can’t be changed.' };
                const character = await ports.characterOf(context);
                return restated(await changesOf(context, character, saw))(
                    await ports.editStatements(context, character, at, {
                        list: { remove: { at: index, saw } },
                    }),
                );
            },
            'settings.statements.add': async (context, { statement, level }) => {
                const at = level ?? (await tabRange(context)).to;
                if (at === 'default') return { rejected: 'Defaults can’t be changed.' };
                const character = await ports.characterOf(context);
                const error = await statementError(statement, () => ports.covered(context, character, statement.set));
                if (error !== null) return { rejected: error };
                return restated(await changesOf(context, character, statement))(
                    await ports.editStatements(context, character, at, { put: [statement] }),
                );
            },
            'settings.switch': async (context, { level, on }) => {
                const range = await applyRange(context);
                if (range.to === 'default') return { rejected: 'Defaults can’t be changed.' };
                const refused = await ports.switchPreset(
                    context,
                    await ports.characterOf(context),
                    range,
                    level.slice('preset:'.length),
                    on,
                );
                return refused === null ? changedBy('any', followRange) : { rejected: refused };
            },
            'settings.newConnection': async (context, { name, type }) => {
                if (labelOfBackend(type) === null) return { rejected: 'There is no such API.' };
                const character = await ports.characterOf(context);
                const range = await applyRange(context);
                if (range.to === 'default') return { rejected: 'Defaults can’t be changed.' };
                const all = { ...ports.defaults(), ...(await ports.view(context, character, range)).values };
                const { levels } = await presentRange(context);
                const switches = await switchesOf(context, character, levels);
                const replaced: string[] = [];
                for (const { level } of levels) {
                    if (!isPresetLevel(level) || switches[level] !== range.to) continue;
                    const alone = await ports.view(context, character, { from: level, to: level });
                    if (alone.valueSources[TYPE] === level) replaced.push(level);
                }
                const own = await serviceOwn(context, character, all, type, {});
                const made = await ports.createPreset(context.user, name, { [TYPE]: type, ...own });
                if ('refused' in made) return { rejected: made.refused };
                const refused = await ports.switchPreset(context, character, range, made.key, true);
                if (refused !== null) return { rejected: refused };
                for (const level of replaced)
                    await ports.switchPreset(context, character, range, level.slice('preset:'.length), false);
                await ports.setViewState(context, RANGE_STATE, { from: 'default', to: `preset:${made.key}` });
                return changedBy('any', followRange);
            },
            'settings.live.recheck': async (context, { force }) => {
                results.delete(context.user.handle);
                if (force === true) forced.add(context.user.handle);
                return { changed: [LIVE_VIEW] };
            },
            'settings.pick.create': async (context, { setting, level, value }) => {
                const pick = pickOf(setting);
                if (typeof pick === 'string') return { rejected: pick };
                if (pick.source.create === undefined) return { rejected: 'This list takes no new entries.' };
                const range = await rangeTo(context, level);
                if (typeof range === 'string') return { rejected: range };
                const at = await liveAt(context, range);
                const created = await pick.source.create(at, value, pick.field);
                results.delete(context.user.handle);
                if ('rejected' in created) return { rejected: created.rejected };
                const current = at.values[setting];
                const next =
                    pick.field.many === true
                        ? [...(Array.isArray(current) ? current : []), created.value]
                        : created.value;
                return written([setting])(await ports.write(context, at.character, range, [[setting, next]]));
            },
            'settings.pick.rename': async (context, { setting, value, label }) => {
                const pick = pickOf(setting);
                if (typeof pick === 'string') return { rejected: pick };
                if (pick.source.rename === undefined) return { rejected: 'This list’s entries can’t be renamed.' };
                const at = await liveAt(context, await tabRange(context));
                return edited(context, await pick.source.rename(at, value, label, pick.field));
            },
            'settings.pick.remove': async (context, { setting, value }) => {
                const pick = pickOf(setting);
                if (typeof pick === 'string') return { rejected: pick };
                if (pick.source.remove === undefined) return { rejected: 'This list’s entries can’t be removed.' };
                const at = await liveAt(context, await tabRange(context));
                return edited(context, await pick.source.remove(at, value, pick.field));
            },
            'settings.range': async (context, range) => {
                const present = await ports.levels(context, await ports.characterOf(context));
                const missing = [range.from, range.to].find((end) => !present.some(({ level }) => level === end));
                if (missing !== undefined) return { rejected: `This tab has no “${levelName(missing)}” level.` };
                const levels = present.map(({ level }) => level);
                if (positionOf(range.from, levels) > positionOf(range.to, levels))
                    return { rejected: 'The range must go from a broader level to a narrower one.' };
                await ports.setViewState(context, RANGE_STATE, range);
                // Tokens resolve over every level (readTokens), whatever the range.
                return changedBy([], followRange);
            },
        },
    });
    return Object.assign(feature, { tabRange, applyRange });
}
