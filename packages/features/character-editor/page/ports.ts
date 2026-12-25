import type { Avatar } from '@st/protocol';
import type { Data } from '@st/protocol/text';
import type { CardValue, Crop, NewParts, TextField, ValueField } from '../protocol.ts';

// The shown field tab: the tab-level setting `char_info/tab`. `watch` fires when its resolved value changes.
export type FieldTab = {
    get(): unknown;
    set(tab: string): void;
    watch(take: (tab: unknown) => void): () => void;
    refresh(): Promise<void>;
};

// What the editor of one page tab takes from the rest of the app.
export type OldPage = {
    // The tab's field tab setting.
    fieldTab(): FieldTab;
    // Opens the character's greeting list (the Swipes dialog).
    openGreetings(character: string, name: Data): void;
    // Opens the character's usage stats in that page's tab. Resolves to why it didn't, or null.
    openUsageStats(character: string): Promise<string | null>;
    // Opens everything the character is or was in. Resolves to why it didn't, or null.
    openHistory(character: string): Promise<string | null>;
    // Pins the character in the legacy page while its editor is open; call the returned function to release it. `ready`:
    // told once that page has read it, which `picture` needs.
    hold(character: string, ready: () => void): () => void;
    cardCounts: CardCounts;
    // Context size of the legacy page's current API, in tokens.
    contextSize(): number;
    // The animated-thumbnails setting, as the character list follows it.
    animated(): boolean;
    actions: CardActions;
    newCharacter: NewCharacterPorts;
};

// A new character to create. `greetings`: in card order. `defaultAt`: index of the default greeting, or null.
// `image`: a data URL, or null.
export type MadeCharacter = {
    name: string;
    fav: boolean;
    world: string | null;
    text: Record<TextField, string>;
    values: Record<ValueField, CardValue>;
    greetings: string[];
    defaultAt: number | null;
    image: string | null;
} & NewParts;

// Legacy page services for a new character.
export type NewCharacterPorts = {
    // Prompts for an image file; resolves to a data URL, or null if none was chosen.
    pickImage(): Promise<string | null>;
    // Opens the crop dialog on `image`, starting from `crop`. Resolves to the chosen crop (`crop: null` for none), or
    // null if cancelled.
    crop(image: string, crop: Crop | null): Promise<{ crop: Crop | null } | null>;
    // Image shown for a character without one: a URL.
    defaultImage: string;
    // Creates the character (`/api/characters/create`) and links its extra books, reporting failures and tags that
    // couldn't be applied. Resolves to its id, or null on failure.
    create(character: MadeCharacter): Promise<string | null>;
    // Starts talking with the character.
    talk(character: string): Promise<void>;
};

// Actions on the character with id `character`, implemented by the rest of the app. Each runs its own dialogs (confirms, file pickers,
// popups) and reports its own failures.
export type CardActions = {
    favorite(character: string, fav: boolean): Promise<void>;
    rename(character: string, name: string): Promise<void>;
    // Asks what goes along if it is or was in any states, and offers Undo.
    remove(character: string): Promise<void>;
    exportCard(character: string, format: 'png' | 'webp' | 'jpeg' | 'json'): Promise<void>;
    duplicate(character: string): Promise<void>;
    toPersona(character: string): Promise<void>;
    openSource(character: string): Promise<void>;
    // Whether the card has a source link.
    hasSource(character: string): Promise<boolean>;
    // Prompts for a replacement card from a file or URL.
    replace(character: string): Promise<void>;
    globalStyles(character: string): Promise<void>;
    nameStyle(character: string): Promise<void>;
    // Prompts for an image, sets it as the avatar, and offers to crop it.
    uploadAvatar(character: string): Promise<void>;
    cropAvatar(character: string): Promise<void>;
    removeAvatar(character: string): Promise<void>;
    // The character's picture as it is now (its thumbnail's URL changes with each new image).
    picture(character: string): Avatar;
    // `worldNames`: all world names. `extraBooks`: books the character links besides its world.
    worldNames(): Data[];
    extraBooks(character: string): Data[];
    linkWorld(character: string, name: string | null): Promise<void>;
    linkExtraBooks(character: string, books: string[]): Promise<void>;
    openWorld(name: string): void;
};

// Server-side token counts for the tab's tokenizer: `COUNTED` fields in order, then each greeting in card order; null
// on failure.
export type CardCounts = (character: string) => Promise<number[] | null>;
