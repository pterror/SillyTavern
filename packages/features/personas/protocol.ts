import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';
import type { Data } from '@st/protocol/text';

// Acts on a chat tab's chat (`@st/tabs`): whom the user plays is a setting, resolved within the tab's level range.
export const PAGE: PageSpec = { id: 'personas', actsOnChat: true };

// The `level` of whom the user plays because the nearest message of theirs above is by them.
export const FROM_MESSAGE = 'message';
// Whom the user plays next in the tab.
export const IN_USE_VIEW = 'personas.inUse';
// The setting it is (settings.js); its value is the character's id.
export const IN_USE_SETTING = 'persona';

// `PersonasView`: the Personas list. A persona is a character: it is made, changed, listed and deleted as one, and says
// where its description goes in its own `persona/…` settings (settings.js).
export const VIEW = 'personas';
export const OPENED_VIEW = 'personas.opened';

export const SORT_ORDERS = ['az', 'za'] as const;
export type SortOrder = (typeof SORT_ORDERS)[number];

export const POSITIONS = ['prompt', 'before_note', 'after_note', 'chat', 'none'] as const;
export type Position = (typeof POSITIONS)[number];
export const ROLES = ['system', 'user', 'assistant'] as const;
export type Role = (typeof ROLES)[number];

export type Lorebook = { id: string; name: Data };
// `character`: id. `lorebook`: the main one it links to. `thumbnail`: a URL, null without a picture.
// `elsewhere`: it is in Characters too.
export type Persona = {
    character: string;
    name: Data;
    title: Data;
    description: Data;
    position: Position;
    depth: number;
    role: Role;
    lorebook: Lorebook | null;
    thumbnail: string | null;
    elsewhere: boolean;
};

// `personas`: by name, as `sortOrder` says.
export type PersonasView = { personas: Persona[]; sortOrder: SortOrder };

// `character`: the one opened in the tab last; null for none yet.
export type OpenedView = { character: string | null };

// `character`: id, or null when the user plays nobody. `name`: the character's, else the user's. `missing`: the character
// is gone. `level`: the settings level that says it, or `FROM_MESSAGE`; `atTop`: that is the top of the tab's range, so it can be unset there.
export type InUseView = {
    character: string | null;
    name: string | null;
    missing: boolean;
    level: string | null;
    atTop: boolean;
};

// In upstream's format; `default_persona` is whom the user-level setting names.
export type Backup = { fileName: string; json: string };

export type Made = { character: string };

// `made`: ids of the characters made. `skipped`: names of personas that were there already, by their image file.
export type Restored = { made: string[]; skipped: string[]; warnings: string[] };

const character = v.pipe(v.string(), v.regex(/^[1-9]\d*$/));

const name = v.pipe(v.string(), v.trim(), v.nonEmpty());

export const actions = {
    // Shows it on the tab's Personas page.
    'personas.open': v.object({ character }),
    // The upload is its picture, if there is one. Outcome: `Made`.
    'personas.create': v.object({ name }),
    // At the range's top level, else the next level down that can hold it. Any character of the library.
    'personas.use': v.object({ character }),
    // At the range's top level.
    'personas.unset': v.object({}),
    // Changes only what is given. The description's place is stated on the character, so it holds wherever they are played.
    'personas.change': v.object({
        character,
        title: v.optional(v.string()),
        description: v.optional(v.string()),
        position: v.optional(v.picklist(POSITIONS)),
        depth: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
        role: v.optional(v.picklist(ROLES)),
    }),
    // Renames whom the user plays; for a user who plays nobody, makes a persona of that name to play.
    'personas.nameUser': v.object({ name }),
    // Outcome: a `Backup` of the Personas list.
    'personas.backup': v.object({}),
    // Outcome: `Restored`.
    'personas.restore': v.object({ backup: v.unknown() }),
} satisfies ActionSchemas;

export const queries = {
    // `Tokens` of the character's description, by the tokenizer of the connection the tab uses.
    'personas.tokens': v.object({ character }),
} satisfies ActionSchemas;

// An estimate without a connection to count with.
export type Tokens = { count: number };
