import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';
import type { NameStyles, Named } from '@st/protocol/name-styles';

// Acts on the chat of the chat tab it acts on (`@st/tabs`): the persona in use is a setting, picked where the tab's level range says.
export const PAGE: PageSpec = { id: 'personas', actsOnChat: true };

// The personas, and the one in use as the tab's level range resolves it.
export const VIEW = 'personas';
// The persona in use as the tab resolves it across every level: what its messages are sent as.
export const IN_USE_VIEW = 'personas.inUse';
// The personas there are, by their avatars.
export const KNOWN_VIEW = 'personas.known';

// Where a persona's description goes in the prompt (`persona_description_positions`).
export const POSITIONS = { inPrompt: 0, topOfNote: 2, bottomOfNote: 3, atDepth: 4, none: 9 } as const;
export const ROLES = { system: 0, user: 1, assistant: 2 } as const;
export const DEFAULT_DEPTH = 2;
export const SORT_ORDERS = ['az', 'za'] as const;
// The least width a persona's tile is laid out at, in CSS pixels; the list fits as many as its width holds. With none
// stated, the list is one column.
export const TILE_SIZE = { min: 80, max: 480 } as const;

export type SortOrder = (typeof SORT_ORDERS)[number];

export type Options = { sortOrder: SortOrder; tileSize: number | null };

// Each held as the setting `personas.<field>`.
export const OPTION_FIELDS = ['sortOrder', 'tileSize'] as const;

// `avatar`: the persona's key, its image's file name. `preview`: the description with its name macros filled in as
// the tab reads them, `{{user}}` being this persona. `image`: the image's URL, `thumbnail` its thumbnail's.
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

// `avatar`: the persona the range's settings name, null when none does; `missing`, when it names one that isn't there.
// `level`: the level stating it; `atTop`: whether that is the range's top level, so that it can be taken back there.
export type InUse = { avatar: string | null; missing: boolean; level: string | null; atTop: boolean };

// `open`: the persona the page shows: the one opened, else the one in use, else none. `chat`: whether the tab has a
// chat, whose messages can be attributed to the persona in use.
export type PersonasView = {
    personas: Persona[];
    open: string | null;
    inUse: InUse;
    options: Options;
    chat: boolean;
    nameStyles: NameStyles;
};

export type KnownView = { avatars: string[] };

// `name`: the persona's name, else the user's name, else null.
export type InUseView = { avatar: string | null; name: string | null };

// A backup in upstream's format: `default_persona` is the user's statement of the persona in use.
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
    // States the persona in use at the range's top level, else the next level down that holds it.
    'personas.use': v.object({ avatar }),
    // Takes back the statement of the persona in use at the range's top level.
    'personas.unset': v.object({}),
    // A persona with the default image.
    'personas.create': v.object({ name, title: v.optional(v.string(), '') }),
    // Names the persona of the user's image `avatar`, making it a persona if it isn't one.
    'personas.name': v.object({ avatar, name }),
    // With the uploaded image: a new persona named `name`, or with `avatar`, that persona's new image.
    'personas.upload': v.union([v.object({ name, description: v.optional(v.string(), '') }), v.object({ avatar })]),
    'personas.edit': v.object({ avatar, fields }),
    'personas.duplicate': v.object({ avatar }),
    'personas.delete': v.object({ avatar }),
    'personas.crop': v.object({ avatar, crop: v.nullable(crop) }),
    // `open`: the persona the page shows; null: the one in use.
    'personas.view': v.object({ open: v.nullable(avatar) }),
    // States the options at the range's top level, as a setting's edit is; a null tile size takes its statement back.
    'personas.options': v.partial(
        v.object({
            sortOrder: v.picklist(SORT_ORDERS),
            tileSize: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(TILE_SIZE.min), v.maxValue(TILE_SIZE.max))),
        }),
    ),
    // A persona made from a character: its image and name, and `description`; one made from it before is overwritten.
    'personas.fromCharacter': v.object({ character: avatar, description: v.string() }),
    // Answers a `Backup`.
    'personas.backup': v.object({}),
    // Takes the personas of a backup that aren't here; answers what it couldn't take.
    'personas.restore': v.object({ backup: v.unknown() }),
} satisfies ActionSchemas;
