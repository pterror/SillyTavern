import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';

export const VIEW = 'presets';
export const PAGE: PageSpec = { id: 'presets', actsOnChat: true };

// What a preset sets, from its settings' metadata. `mixed`: settings of more than one group, or none.
export const PRESET_GROUPS = ['sampling', 'template', 'prompt', 'connection', 'theme', 'other', 'mixed'] as const;
export type PresetGroup = (typeof PRESET_GROUPS)[number];
export const GROUP_LABELS: Record<PresetGroup, string> = {
    sampling: 'Sampling',
    template: 'Template',
    prompt: 'Prompt',
    connection: 'Connection',
    theme: 'Theme',
    other: 'Other',
    mixed: 'Mixed',
};

// The parts of a setting's metadata (settings-index.js) that decide its group.
export type GroupMeta = {
    readonly page?: readonly string[];
    readonly sections?: readonly string[];
    readonly connection?: string;
    readonly category?: string;
    readonly family?: string;
};

// Chat completion's prompt list and order carry no `category`.
const PROMPT_SETTINGS: readonly string[] = ['chat/prompts', 'chat/prompt_order'];
const SAMPLING_FAMILIES: readonly string[] = ['cc', 'textgen', 'novel', 'kobold'];

export function settingGroupOf(name: string, meta: GroupMeta | undefined): Exclude<PresetGroup, 'mixed'> {
    if (meta === undefined) return 'other';
    if (meta.connection !== undefined) return 'connection';
    const sections = meta.sections ?? [];
    if (
        sections.some((section) => section.startsWith('template.')) ||
        /^power_user\.(instruct|context|sysprompt|reasoning)\./.test(meta.page?.[0] ?? '')
    )
        return 'template';
    if (sections.includes('theme')) return 'theme';
    if (meta.category === 'prompt' || PROMPT_SETTINGS.includes(name)) return 'prompt';
    if (sections.some((section) => section.startsWith('preset.'))) return 'sampling';
    return meta.family !== undefined && SAMPLING_FAMILIES.includes(meta.family) ? 'sampling' : 'other';
}

export function presetGroupOf(names: readonly string[], metaOf: (name: string) => GroupMeta | undefined): PresetGroup {
    const groups = new Set(names.map((name) => settingGroupOf(name, metaOf(name))));
    const [only] = groups;
    return groups.size === 1 && only !== undefined ? only : 'mixed';
}

// A settings statement, as `@st/settings/protocol` defines it.
export type PresetStatement = { set: unknown; aspect: string; value: unknown };
// `key`: the preset's level is `preset:<key>`. `settings`: setting key -> the value this preset states.
export type AnyPreset = {
    key: string;
    name: string;
    settings: Record<string, unknown>;
    statements: PresetStatement[];
    group: PresetGroup;
};
// File format of the preset list's import and export.
export type PresetFile = { name: string; settings: Record<string, unknown> };
// A bundled preset a new preset can start from. `label`: its kind, e.g. "Instruct".
export type BuiltIn = { id: string; name: string; label: string };
export type PresetsView = {
    all: AnyPreset[];
    // By kind, then name.
    builtIn: BuiltIn[];
};

// Upstream file kinds handled here: the parts of a master import/export file (instruct, context, system prompt and
// reasoning templates, text completion preset), plus a theme.
export const UPSTREAM_KINDS = ['instruct', 'context', 'sysprompt', 'reasoning', 'preset', 'theme'] as const;
export type UpstreamKind = (typeof UPSTREAM_KINDS)[number];

const name = v.pipe(v.string(), v.trim(), v.minLength(1));
const kind = v.picklist(UPSTREAM_KINDS);
export const actions = {
    // `from`: a level of the tab's range whose statements the new preset copies; `builtIn`: a `BuiltIn` id whose
    // statements it copies. Neither: the preset starts empty.
    'presets.all.create': v.object({ name, from: v.optional(v.string()), builtIn: v.optional(v.string()) }),
    'presets.all.rename': v.object({ name, to: name }),
    'presets.all.delete': v.object({ name }),
    'presets.all.import': v.object({ name, settings: v.record(v.string(), v.unknown()), overwrite: v.boolean() }),
    // Switches the preset on first at the top level of the tab's range. That level's own statements still win, unless
    // `show`: then the level's statements of the preset's settings are removed, so the preset's values take effect.
    'presets.all.switchOn': v.object({ name, show: v.optional(v.boolean()) }),
    // Writes an upstream file's values into preset `name` (created if missing), then switches it on as `switchOn` with
    // `show`. The outcome lists what couldn't be imported (`importWarnings`).
    'presets.upstream.import': v.object({ kind, name, file: v.record(v.string(), v.unknown()) }),
    // Outcome: one upstream file per kind, with settings as the tab's range resolves them (`exportedFiles`).
    'presets.upstream.export': v.object({ kinds: v.array(kind) }),
} satisfies ActionSchemas;

/** Warnings from a `presets.upstream.import` outcome; [] if absent. */
export function importWarnings(outcome: unknown): string[] {
    const warnings = (outcome as { warnings?: unknown } | undefined)?.warnings;
    return Array.isArray(warnings) ? warnings.filter((warning): warning is string => typeof warning === 'string') : [];
}

/** Files by kind from a `presets.upstream.export` outcome; {} if absent. */
export function exportedFiles(outcome: unknown): Partial<Record<UpstreamKind, Record<string, unknown>>> {
    const files = (outcome as { files?: unknown } | undefined)?.files;
    return files !== null && typeof files === 'object' && !Array.isArray(files)
        ? (files as Partial<Record<UpstreamKind, Record<string, unknown>>>)
        : {};
}
