import * as v from 'valibot';
import type { ActionSchemas } from '@st/protocol';

export const VIEW = 'presets';
// A preset as the list of every preset shows it: `settings`, what it states, by setting.
export type AnyPreset = { name: string; settings: Record<string, unknown> };
// A preset's file, as the list exports and imports it.
export type PresetFile = { name: string; settings: Record<string, unknown> };
export type PresetsView = {
    /** Every preset, by name. */
    all: AnyPreset[];
};

// The kinds of upstream's files imported and exported here: those a master import or export file names its parts by
// (the instruct, context, system prompt and reasoning templates, and a text completion preset), and a theme.
export const UPSTREAM_KINDS = ['instruct', 'context', 'sysprompt', 'reasoning', 'preset', 'theme'] as const;
export type UpstreamKind = (typeof UPSTREAM_KINDS)[number];

const name = v.pipe(v.string(), v.trim(), v.minLength(1));
const kind = v.picklist(UPSTREAM_KINDS);
export const actions = {
    // Of the list of every preset. `from`: a level of the tab whose statements the new preset copies; none, empty.
    'presets.all.create': v.object({ name, from: v.optional(v.string()) }),
    'presets.all.rename': v.object({ name, to: name }),
    'presets.all.delete': v.object({ name }),
    'presets.all.import': v.object({ name, settings: v.record(v.string(), v.unknown()), overwrite: v.boolean() }),
    // Switches the preset on at the top level of the tab's range, first; the level's own statements still win, unless
    // `show`: then that level's own statements of the settings the preset states are taken back, so its values show.
    'presets.all.switchOn': v.object({ name, show: v.optional(v.boolean()) }),
    // An upstream formatting file's values written into the preset with the name (a new one if none has it), which
    // is then switched on at the top level of the tab's range, first, taking back that level's own statements of the
    // settings it states so its values show; answers what of it couldn't be imported (`importWarnings`).
    'presets.upstream.import': v.object({ kind, name, file: v.record(v.string(), v.unknown()) }),
    // Answers the settings of each kind as the tab's range resolves them, as upstream's files (`exportedFiles`).
    'presets.upstream.export': v.object({ kinds: v.array(kind) }),
} satisfies ActionSchemas;

/** What of an imported file couldn't be imported, from the answer to `presets.upstream.import`. */
export function importWarnings(outcome: unknown): string[] {
    const warnings = (outcome as { warnings?: unknown } | undefined)?.warnings;
    return Array.isArray(warnings) ? warnings.filter((warning): warning is string => typeof warning === 'string') : [];
}

/** The files of the answer to `presets.upstream.export`, by kind. */
export function exportedFiles(outcome: unknown): Partial<Record<UpstreamKind, Record<string, unknown>>> {
    const files = (outcome as { files?: unknown } | undefined)?.files;
    return files !== null && typeof files === 'object' && !Array.isArray(files)
        ? (files as Partial<Record<UpstreamKind, Record<string, unknown>>>)
        : {};
}
