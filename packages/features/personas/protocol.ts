import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';
import type { NameStyles, Named } from '@st/protocol/name-styles';

// Acts on a chat tab's chat (`@st/tabs`): the persona in use is a setting, resolved within the tab's level range.
export const PAGE: PageSpec = { id: 'personas', actsOnChat: true };

// All personas, plus the one in use within the tab's level range.
export const VIEW = 'personas';
// Persona in use resolved across all levels; the tab's messages are sent as it.
export const IN_USE_VIEW = 'personas.inUse';
// Avatars of all personas.
export const KNOWN_VIEW = 'personas.known';

// Prompt position of a persona's description; matches upstream `persona_description_positions`.
export const POSITIONS = { inPrompt: 0, topOfNote: 2, bottomOfNote: 3, atDepth: 4, none: 9 } as const;
export const ROLES = { system: 0, user: 1, assistant: 2 } as const;
export const DEFAULT_DEPTH = 2;
export const SORT_ORDERS = ['az', 'za'] as const;
// Minimum tile width in CSS pixels; the list fits as many columns as its width allows. Unset: one column.
export const TILE_SIZE = { min: 80, max: 480 } as const;

export type SortOrder = (typeof SORT_ORDERS)[number];

export type Options = { sortOrder: SortOrder; tileSize: number | null };

export const OPTION_FIELDS = ['sortOrder', 'tileSize'] as const;
// The setting each option is stored as (settings.js).
export const OPTION_SETTINGS = {
    sortOrder: 'persona/sort_order',
    tileSize: 'persona/tile_size',
} as const satisfies Record<(typeof OPTION_FIELDS)[number], string>;
// The setting holding the persona in use (settings.js).
export const IN_USE_SETTING = 'persona';

// `avatar`: the persona's key, which is its image file name. `preview`: `description` with name macros expanded for the
// tab, `{{user}}` being this persona. `image`, `thumbnail`: URLs.
export type Persona = {
    avatar: string;
    name: Named;
    title: string;
    description: string;
    preview: string;
    position: number;
    depth: number;
    role: number;
    lorebook: string;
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

// `name`: persona name, else the user's name, else null.
export type InUseView = { avatar: string | null; name: string | null };

// Backup in upstream's format; `default_persona` is the user-level persona in use.
export type Backup = { fileName: string; json: string };

const avatar = v.pipe(v.string(), v.minLength(1));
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

export const actions = {
    // Sets the persona in use at the range's top level, else the next level down that can hold it.
    'personas.use': v.object({ avatar }),
    // Unsets the persona in use at the range's top level.
    'personas.unset': v.object({}),
    // Creates a persona with the default image.
    'personas.create': v.object({ name, title: v.optional(v.string(), '') }),
    // Renames the persona with image `avatar`; makes the image a persona if it isn't one.
    'personas.name': v.object({ avatar, name }),
    // Uses the uploaded image for a new persona `name`, or as the new image of persona `avatar`.
    'personas.upload': v.union([v.object({ name, description: v.optional(v.string(), '') }), v.object({ avatar })]),
    'personas.edit': v.object({ avatar, fields }),
    'personas.duplicate': v.object({ avatar }),
    'personas.delete': v.object({ avatar }),
    'personas.crop': v.object({ avatar, crop: v.nullable(crop) }),
    // `open`: persona to show; null shows the one in use.
    'personas.view': v.object({ open: v.nullable(avatar) }),
    // Sets options at the range's top level, like a setting edit; `tileSize: null` unsets it.
    'personas.options': v.partial(
        v.object({
            sortOrder: v.picklist(SORT_ORDERS),
            tileSize: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(TILE_SIZE.min), v.maxValue(TILE_SIZE.max))),
        }),
    ),
    // Creates a persona from a character's image and name with `description`, overwriting one made from it before.
    'personas.fromCharacter': v.object({ character: avatar, description: v.string() }),
    // Outcome: a `Backup`.
    'personas.backup': v.object({}),
    // Imports the backup's personas that don't exist yet. Outcome: `{ skipped }`, names not imported.
    'personas.restore': v.object({ backup: v.unknown() }),
} satisfies ActionSchemas;
