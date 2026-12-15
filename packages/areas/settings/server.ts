import {
    FIELDS,
    VIEW,
    DEFAULT_RANGE,
    FULL_RANGE,
    isLevel,
    LIMITS,
    SAMPLER_NAMES,
    actions,
    fieldAt,
    rangeOf,
    rangeWithin,
    errorOf,
    positionOf,
} from './protocol.ts';
import type { HeldSettings, Level, LevelRange, PresentLevel, Range, SamplerSelect, SettingsView } from './protocol.ts';
import type { ChatOwner } from '@st/protocol';
import { levelName } from '@st/protocol/levels';
import { defineArea } from '@st/server-ui';
import type { ActionResult, ChatRef, User, ViewContext } from '@st/server-ui';
import { MINUS_ONE_BACKENDS, limitsOfSettings } from './model-limits.ts';
import type { ModelLists, ModelRecord } from './model-limits.ts';

const USER_RANGE: LevelRange = { from: 'default', to: 'user' };

export type Ports = {
    // `context`: the tab the settings are read for, whose places (tab, device, line) the cascade reads besides the owner's.
    view(
        context: ViewContext,
        owner: ChatOwner | null,
        range: LevelRange,
    ): Promise<{ settings: Record<string, unknown>; sources: Record<string, string> }>;
    // The levels the tab has, broadest first.
    levels(context: ViewContext, owner: ChatOwner | null): Promise<PresentLevel[]>;
    // Writes each entry at the range's top level, else at the next level down in the range that holds it, or none
    // when one has no such level; answers why, or null.
    write(
        context: ViewContext,
        owner: ChatOwner | null,
        range: LevelRange,
        entries: [path: string, value: unknown][],
    ): Promise<string | null>;
    // Switches the preset with the key on or off at the range's top level; answers why not, or null.
    switchPreset(
        context: ViewContext,
        owner: ChatOwner | null,
        range: LevelRange,
        key: string,
        on: boolean,
    ): Promise<string | null>;
    // What of `settings` (as `view` answers them) the page holds outside the fields.
    held(settings: Record<string, unknown>): HeldSettings;
    ownerOf(user: User, chat: ChatRef): Promise<ChatOwner | null>;
    models(user: User, source: string): readonly ModelRecord[];
    defaults(): Record<string, unknown>;
    // A tab's view state: settings under `view/`, stated at the tab's place unless their order says otherwise.
    viewState(context: ViewContext, name: string): Promise<unknown>;
    setViewState(context: ViewContext, name: string, value: unknown): Promise<void>;
};

const RANGE_STATE = 'view/settings/range';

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

const textAt = (settings: Record<string, unknown>, path: string): string => {
    const value = valueAt(settings, path);
    return typeof value === 'string' ? value : '';
};

function rangesFor(settings: Record<string, unknown>, models: ModelLists) {
    const ranges: Record<string, Range> = {};
    const unlocked = valueAt(settings, 'power_user.max_context_unlocked') === true;
    for (const field of FIELDS) if (field.limits !== undefined) ranges[field.id] = rangeOf(field, unlocked);
    const oai = valueAt(settings, 'oai_settings');
    const limits = limitsOfSettings(
        oai !== null && typeof oai === 'object' ? (oai as Record<string, unknown>) : {},
        models,
    );
    ranges['openai_max_context'] = { min: 512, max: limits.context, step: 1 };
    ranges['temp_openai'] = { min: 0, max: limits.temperature, step: 0.01 };
    ranges['freq_pen_openai'] = { ...limits.penalties, step: 0.01 };
    ranges['pres_pen_openai'] = { ...limits.penalties, step: 0.01 };
    const minusOne = MINUS_ONE_BACKENDS.includes(textAt(settings, 'textgenerationwebui_settings.type'));
    ranges['top_k_textgenerationwebui'] = { min: minusOne ? -1 : 0, max: 500, step: 1 };
    ranges['mirostat_mode_textgenerationwebui'] = { min: 0, max: 2, step: minusOne ? 2 : 1 };
    return ranges;
}

const SAMPLER_SELECT = 'power_user.sampler_select';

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

const isSource = (value: string): value is Exclude<Level, 'default'> => isLevel(value) && value !== 'default';

// `followRange`: other areas' views that read the tab's range (through `tabRange`), sent again when it changes. The
// range is the tab's view state.
export function settingsArea(ports: Ports, { followRange = [] }: { followRange?: string[] } = {}) {
    const ownerOf = async (context: ViewContext) => (context.chat ? ports.ownerOf(context.user, context.chat) : null);
    const presentRange = async (context: ViewContext) => {
        const [stated, levels] = await Promise.all([
            ports.viewState(context, RANGE_STATE),
            ownerOf(context).then((owner) => ports.levels(context, owner)),
        ]);
        const range = rangeWithin(
            isRange(stated) ? stated : DEFAULT_RANGE,
            levels.map(({ level }) => level),
        );
        return { range, levels };
    };
    // The tab's stated range, its ends on levels the tab has.
    const tabRange = async (context: ViewContext): Promise<LevelRange> => (await presentRange(context)).range;

    const read = async (context: ViewContext): Promise<SettingsView> => {
        const owner = await ownerOf(context);
        const { range, levels } = await presentRange(context);
        const [settingsView, whole] = await Promise.all([
            ports.view(context, owner, range),
            ports.view(context, owner, FULL_RANGE),
        ]);
        const values: SettingsView['values'] = {};
        const sources: SettingsView['sources'] = {};
        const defaults = ports.defaults();
        for (const field of FIELDS) {
            values[field.path] = valueAt(settingsView.settings, field.path) ?? valueAt(defaults, field.path);
            const level = settingsView.sources[field.path];
            if (level !== undefined && isSource(level)) sources[field.path] = level;
        }
        const counts: SettingsView['counts'] = {};
        for (const field of FIELDS) {
            const level = whole.sources[field.path];
            if (level !== undefined && isSource(level)) counts[level] = (counts[level] ?? 0) + 1;
        }
        return {
            levels,
            range,
            values,
            sources,
            counts,
            ranges: rangesFor(settingsView.settings, (source) => ports.models(context.user, source)),
            api: {
                main: textAt(settingsView.settings, 'main_api'),
                source: textAt(settingsView.settings, 'oai_settings.chat_completion_source'),
                textgen: textAt(settingsView.settings, 'textgenerationwebui_settings.type'),
            },
            samplerSelects: samplerSelectsOf(settingsView.settings),
            held: ports.held(settingsView.settings),
        };
    };

    const changed: ActionResult = { changed: [VIEW] };
    const written = (refused: string | null): ActionResult => (refused === null ? changed : { rejected: refused });

    const area = defineArea({
        schemas: actions,
        views: { [VIEW]: read },
        followChat: [VIEW],
        actions: {
            'settings.set': async (context, { path, value }) => {
                const field = fieldAt(path);
                if (!field) return { rejected: 'There is no such setting.' };
                const owner = await ownerOf(context);
                const range = await tabRange(context);
                const settingsView = await ports.view(context, owner, range);
                const ranges = rangesFor(settingsView.settings, (source) => ports.models(context.user, source));
                const error = errorOf(
                    field,
                    value,
                    ranges[field.id] ?? { min: field.min, max: field.max, step: field.step },
                );
                if (error !== null) return { rejected: error };
                if (
                    field.id === 'mirostat_mode_textgenerationwebui' &&
                    value === 1 &&
                    MINUS_ONE_BACKENDS.includes(textAt(settingsView.settings, 'textgenerationwebui_settings.type'))
                )
                    return { rejected: 'Mirostat mode 1 isn’t available on this backend.' };
                const entries: [string, unknown][] = [[path, value]];
                if (field.excludes !== undefined && value !== 0) entries.push([field.excludes, 0]);
                return written(await ports.write(context, owner, range, entries));
            },
            'settings.unset': async (context, { path }) => {
                if (!fieldAt(path)) return { rejected: 'There is no such setting.' };
                const range = await tabRange(context);
                if (range.to === 'default') return { rejected: 'Defaults can’t be removed.' };
                return written(await ports.write(context, await ownerOf(context), range, [[path, undefined]]));
            },
            'settings.reset': async (context, { path }) => {
                const field = fieldAt(path);
                if (!field) return { rejected: 'There is no such setting.' };
                const owner = await ownerOf(context);
                const range = await tabRange(context);
                if (range.to === 'default') return { rejected: 'Already at the default.' };
                return written(
                    await ports.write(context, owner, range, [
                        [path, structuredClone(valueAt(ports.defaults(), path))],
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
                const neutral = neutralOf(textAt(settingsView.settings, 'textgenerationwebui_settings.type'));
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
                const backend = change.backend ?? textAt(own.settings, 'textgenerationwebui_settings.type');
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
                delete selects[backend ?? textAt(own.settings, 'textgenerationwebui_settings.type')];
                return written(await ports.write(context, owner, range, [[SAMPLER_SELECT, selects]]));
            },
            // The selections the page kept in its own storage, which were the user's.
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
    // The range of levels the tab reads and writes settings in, as its level picker states it.
    return Object.assign(area, { tabRange });
}
