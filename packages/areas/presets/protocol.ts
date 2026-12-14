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
] as const;
export type Family = (typeof FAMILIES)[number];
export type Preset = { name: string; data: Record<string, unknown> };
export type Catalog = {
    selected: string;
    presets: Preset[];
    enabled?: boolean;
    current?: Record<string, unknown>;
};
/** The connection profiles: the presets holding connection settings and no section's, and the one in use, '' for none. */
export type Profiles = { selected: string; names: string[] };
export type PresetsView = Record<Family, Catalog> & {
    profiles: Profiles;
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
    /** `name`: '' for no profile. */
    'presets.profile': v.object({ name: v.string() }),
} satisfies ActionSchemas;

/** What of an imported preset couldn't be imported, from the answer to `presets.import`. */
export function importWarnings(outcome: unknown): string[] {
    const warnings = (outcome as { warnings?: unknown } | undefined)?.warnings;
    return Array.isArray(warnings) ? warnings.filter((warning): warning is string => typeof warning === 'string') : [];
}
