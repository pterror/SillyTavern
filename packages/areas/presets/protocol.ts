import * as v from 'valibot';
import type { ActionSchemas } from '@st/protocol';

export const VIEW = 'presets';
// `settings`: setting key -> the value this preset states.
export type AnyPreset = { name: string; settings: Record<string, unknown> };
// File format of the preset list's import and export.
export type PresetFile = { name: string; settings: Record<string, unknown> };
export type PresetsView = {
    all: AnyPreset[];
};

// Upstream file kinds handled here: the parts of a master import/export file (instruct, context, system prompt and
// reasoning templates, text completion preset), plus a theme.
export const UPSTREAM_KINDS = ['instruct', 'context', 'sysprompt', 'reasoning', 'preset', 'theme'] as const;
export type UpstreamKind = (typeof UPSTREAM_KINDS)[number];

const name = v.pipe(v.string(), v.trim(), v.minLength(1));
const kind = v.picklist(UPSTREAM_KINDS);
export const actions = {
    // `from`: a level of the tab's range whose statements the new preset copies; omitted, the preset starts empty.
    'presets.all.create': v.object({ name, from: v.optional(v.string()) }),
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
