import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';
import type { Data } from '@st/protocol/text';

export const VIEW = 'presets';
export const PAGE: PageSpec = { id: 'presets', actsOnChat: true };

// What a preset sets, from its settings' metadata. `mixed`: settings of more than one group, or none.
export const PRESET_GROUPS = ['sampling', 'template', 'prompt', 'connection', 'theme', 'other', 'mixed'] as const;
export type PresetGroup = (typeof PRESET_GROUPS)[number];

// What decides a setting's group: its declaration's `connection` and `tags` (settings-index.js), and `files`, the
// sections of the upstream preset, template and theme files holding it (src/settings-model/upstream-files.js).
export type GroupMeta = {
    readonly connection?: string | undefined;
    readonly tags?: readonly string[] | undefined;
    readonly files: readonly string[];
};

export function settingGroupOf(meta: GroupMeta | undefined): Exclude<PresetGroup, 'mixed'> {
    if (meta === undefined) return 'other';
    if (meta.connection !== undefined) return 'connection';
    if (meta.files.some((section) => section.startsWith('template.'))) return 'template';
    if (meta.files.includes('theme')) return 'theme';
    const page = meta.tags?.[0];
    if (page === 'prompts') return 'prompt';
    return page === 'response' || meta.files.some((section) => section.startsWith('preset.')) ? 'sampling' : 'other';
}

export function presetGroupOf(names: readonly string[], metaOf: (name: string) => GroupMeta | undefined): PresetGroup {
    const groups = new Set(names.map((name) => settingGroupOf(metaOf(name))));
    const [only] = groups;
    return groups.size === 1 && only !== undefined ? only : 'mixed';
}

// A settings statement, as `@st/settings/protocol` defines it.
export type PresetStatement = { set: unknown; aspect: string; value: unknown };
// `key`: the preset's level is `preset:<key>`. `settings`: setting key -> the value this preset states.
export type AnyPreset = {
    key: string;
    name: Data;
    settings: Record<string, unknown>;
    statements: PresetStatement[];
    group: PresetGroup;
};
// File format of the preset list's import and export.
export type PresetFile = { name: string; settings: Record<string, unknown> };
// The kinds of bundled preset, as upstream names them (SECTION_LABELS in src/settings-model/presets.js).
export const BUILT_IN_KINDS = [
    'Chat Completion',
    'Text Completion',
    'NovelAI',
    'KoboldAI',
    'Instruct',
    'Context',
    'System Prompt',
    'Reasoning',
    'Theme',
] as const;
export type BuiltInKind = (typeof BUILT_IN_KINDS)[number];
// A bundled preset a new preset can start from. `label`: its kind.
export type BuiltIn = { id: string; name: Data; label: BuiltInKind };
export type PresetsView = {
    all: AnyPreset[];
    // By kind, then name.
    builtIn: BuiltIn[];
};

// Upstream file kinds handled here: the parts of a master import/export file (instruct, context, system prompt and
// reasoning templates, text completion preset), a theme and a chat completion preset.
export const UPSTREAM_KINDS = ['instruct', 'context', 'sysprompt', 'reasoning', 'preset', 'theme', 'openai'] as const;
export type UpstreamKind = (typeof UPSTREAM_KINDS)[number];
// The kinds that are only imported: NovelAI and KoboldAI presets.
export const IMPORT_KINDS = [...UPSTREAM_KINDS, 'novel', 'kobold'] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

const name = v.pipe(v.string(), v.trim(), v.minLength(1));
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
    // `show`, unless `on` is false. The outcome lists what couldn't be imported (`importWarnings`).
    'presets.upstream.import': v.object({
        kind: v.picklist(IMPORT_KINDS),
        name,
        file: v.record(v.string(), v.unknown()),
        on: v.optional(v.boolean()),
    }),
    // Outcome: one upstream file per kind, with settings as the tab's range resolves them (`exportedFiles`), and what
    // the files can't say (`importWarnings`).
    'presets.upstream.export': v.object({ kinds: v.array(v.picklist(UPSTREAM_KINDS)) }),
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
