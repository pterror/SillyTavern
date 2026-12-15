import * as v from 'valibot';
import type { ActionSchemas } from '@st/protocol';

export const VIEW = 'presets';
export const FAMILIES = [
    'kobold',
    'novel',
    'openai',
    'textgenerationwebui',
    'sysprompt',
    'context',
    'instruct',
    'reasoning',
    // The connection profiles: the presets holding connection settings and no section's.
    'connection',
] as const;
export type Family = (typeof FAMILIES)[number];
export type Preset = { name: string; data: Record<string, unknown> };
export type Catalog = {
    selected: string;
    presets: Preset[];
    enabled?: boolean;
    current?: Record<string, unknown>;
};
// A preset as the list of every preset shows it: `settings`, what it states, by setting; `on`, whether the tab reads it.
export type AnyPreset = { name: string; settings: Record<string, unknown>; on: boolean };
// A preset's file, as the list exports and imports it.
export type PresetFile = { name: string; settings: Record<string, unknown> };
export type PresetsView = Record<Family, Catalog> & {
    /** Every preset, by name. */
    all: AnyPreset[];
    /** The connection settings as resolved for the range, by their paths in the page's settings. */
    connection: Record<string, unknown>;
    /** Lets the remaining settings writers acknowledge precisely the settings this view changed. */
    settingsHashes: Record<string, number>;
};

const family = v.picklist(FAMILIES);
const name = v.pipe(v.string(), v.trim(), v.minLength(1));
export const actions = {
    'presets.select': v.object({ family, name: v.string() }),
    'presets.save': v.object({ family, name, activate: v.optional(v.boolean(), true) }),
    'presets.rename': v.object({ family, name, to: name }),
    'presets.delete': v.object({ family, name }),
    'presets.restore': v.object({ family, name }),
    'presets.import': v.object({
        family,
        name,
        data: v.record(v.string(), v.unknown()),
        overwrite: v.boolean(),
        activate: v.optional(v.boolean(), true),
    }),
    'presets.order': v.object({ family, names: v.array(v.string()) }),
    // Of the list of every preset. `from`: a level of the tab whose statements the new preset copies; none, empty.
    'presets.all.create': v.object({ name, from: v.optional(v.string()) }),
    'presets.all.rename': v.object({ name, to: name }),
    'presets.all.delete': v.object({ name }),
    'presets.all.import': v.object({ name, settings: v.record(v.string(), v.unknown()), overwrite: v.boolean() }),
    // At the top level of the tab's range.
    'presets.all.switch': v.object({ name, on: v.boolean() }),
} satisfies ActionSchemas;

/** What of an imported preset couldn't be imported, from the answer to `presets.import`. */
export function importWarnings(outcome: unknown): string[] {
    const warnings = (outcome as { warnings?: unknown } | undefined)?.warnings;
    return Array.isArray(warnings) ? warnings.filter((warning): warning is string => typeof warning === 'string') : [];
}
