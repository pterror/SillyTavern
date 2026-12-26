import * as v from 'valibot';
import type { ActionSchemas } from '@st/protocol';
import type { NameValues } from '@st/protocol/voice';

/** What the names in a text stand for where the tab is: `NamesView`. */
export const NAMES_VIEW = 'texts.names';
export type NamesView = NameValues;

/** The user's searches kept for running again: `PresetsView`. */
export const PRESETS_VIEW = 'texts.presets';

/** `find` is a regular expression, with `flags`. */
export type Preset = { id: string; name: string; find: string; flags: string; replace: string };
/** Presets run one after the other, the app's own cleanups among them. */
export type PresetList = { id: string; name: string; presetIds: string[] };
export type PresetsView = { presets: Preset[]; lists: PresetList[] };

/** `estimate`: why it is only one, for the user; null where it isn't. */
export type TokenCount = { count: number; estimate: string | null };

const name = v.pipe(v.string(), v.trim(), v.nonEmpty());
const nullable = v.nullable(v.string());

export const actions = {
    /** Outcome: the `NameValues` of a `NameScope`. */
    'texts.namesOf': v.object({
        history: v.optional(v.string()),
        at: v.optional(v.string()),
        character: v.optional(v.string()),
        speaker: nullable,
        persona: nullable,
        user: nullable,
    }),
    /** Outcome: the `TokenCount` of a text that isn't stored; null without a connection to count for. */
    'texts.count': v.object({ text: v.string() }),
    /** Stores the image file that comes with it. Outcome: its address. */
    'texts.image': v.object({}),
    'texts.savePreset': v.object({
        name,
        find: v.pipe(v.string(), v.nonEmpty()),
        flags: v.string(),
        replace: v.string(),
    }),
    'texts.deletePreset': v.object({ id: v.string() }),
    'texts.saveList': v.object({ name, presetIds: v.pipe(v.array(v.string()), v.nonEmpty()) }),
    'texts.deleteList': v.object({ id: v.string() }),
} satisfies ActionSchemas;
