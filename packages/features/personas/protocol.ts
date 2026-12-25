import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';
import type { NameStyles } from '@st/protocol/name-styles';
import type { Data } from '@st/protocol/text';

// Acts on a chat tab's chat (`@st/tabs`): whom the user plays is a setting, resolved within the tab's level range.
export const PAGE: PageSpec = { id: 'personas', actsOnChat: true };

// Whom the user plays next in the tab.
export const IN_USE_VIEW = 'personas.inUse';
// The setting it is (settings.js); its value is the character's id.
export const IN_USE_SETTING = 'persona';

export const SORT_ORDERS = ['az', 'za'] as const;
export type SortOrder = (typeof SORT_ORDERS)[number];

// `character`: id, or null when the user plays nobody. `name`: the character's, else the user's. `missing`: the character
// is gone. `level`: the settings level that says it; `atTop`: that is the top of the tab's range, so it can be unset there.
export type InUseView = {
    character: string | null;
    name: string | null;
    missing: boolean;
    level: string | null;
    atTop: boolean;
};

// In upstream's format; `default_persona` is whom the user-level setting names.
export type Backup = { fileName: string; json: string };

// `made`: ids of the characters made. `skipped`: names of personas that were there already, by their image file.
export type Restored = { made: string[]; skipped: string[]; warnings: string[] };

const character = v.pipe(v.string(), v.regex(/^[1-9]\d*$/));

export const actions = {
    // At the range's top level, else the next level down that can hold it. Any character of the library.
    'personas.use': v.object({ character }),
    // At the range's top level.
    'personas.unset': v.object({}),
    // Outcome: a `Backup` of the Personas list.
    'personas.backup': v.object({}),
    // Outcome: `Restored`.
    'personas.restore': v.object({ backup: v.unknown() }),
} satisfies ActionSchemas;

// Used only by the old Personas page (page/), whose views and other actions are gone: a persona is a character, made,
// changed, listed and deleted as one.
export const VIEW = 'personas';
export const KNOWN_VIEW = 'personas.known';
// Prompt position of a persona's description; matches upstream `persona_description_positions`.
export const POSITIONS = { inPrompt: 0, topOfNote: 2, bottomOfNote: 3, atDepth: 4, none: 9 } as const;
export const ROLES = { system: 0, user: 1, assistant: 2 } as const;
export const DEFAULT_DEPTH = 2;
export type Options = { sortOrder: SortOrder };
// `avatar`: the persona's key, which is its image file name. `thing`: the entity id its name style is stored under.
// `image`, `thumbnail`: URLs.
export type Persona = {
    avatar: string;
    name: Data;
    thing: string;
    title: Data;
    description: Data;
    position: number;
    depth: number;
    role: number;
    lorebook: Data;
    thumbnail: string;
    image: string;
    crop: Crop | null;
};

export type Crop = { x: number; y: number; width: number; height: number };

// `avatar`: persona set within the range, or null. `missing`: `avatar` names a persona that doesn't exist. `level`:
// the level that sets it. `atTop`: `level` is the range's top level, so it can be unset there.
export type InUse = { avatar: string | null; missing: boolean; level: string | null; atTop: boolean };

// `open`: persona shown on the page: the opened one, else the one in use, else null. `chat`: whether the tab has a chat
// (whose messages can be attributed to the persona in use).
export type PersonasView = {
    personas: Persona[];
    open: string | null;
    inUse: InUse;
    options: Options;
    chat: boolean;
    nameStyles: NameStyles;
};
export type KnownView = { avatars: string[] };
const name = v.pipe(v.string(), v.trim(), v.minLength(1));
const crop = v.object({ x: v.number(), y: v.number(), width: v.number(), height: v.number() });

export const fields = v.partial(
    v.object({
        name,
        title: v.string(),
        description: v.string(),
        position: v.picklist(Object.values(POSITIONS)),
        depth: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(9999)),
        role: v.picklist(Object.values(ROLES)),
        lorebook: v.string(),
    }),
);

export type Fields = v.InferOutput<typeof fields>;
