import type { CardValue, Crop, NewParts, TextField, ValueField } from '../protocol.ts';
import type { Edited, TextPort } from './writer.ts';

// The shown field tab: the tab-level setting `char_info/tab`. `watch` fires when its resolved value changes.
export type FieldTab = {
    get(): unknown;
    set(tab: string): void;
    watch(take: (tab: unknown) => void): () => void;
    refresh(): Promise<void>;
};

// Options for the legacy page's shared field editor (chat-text/editor.js) over `text`. `kind`: card text kind, for
// rendering. `avatar`: character whose macros are substituted. `edited` is called after each edit; the editor's undo
// and redo keys call `undo` and `redo`. `find`: enables find and replace.
export type EditorOptions = {
    avatar: string;
    kind: 'notes' | 'literal' | 'greeting';
    label: string;
    placeholder: string;
    find: boolean;
    text: TextPort;
    edited(): void;
    undo: () => void;
    redo: () => void;
};
export type FieldEditor = Edited & { stop(): void };

export type OldPage = {
    fieldTab(session: string): FieldTab;
    editor(host: HTMLElement, options: EditorOptions): FieldEditor;
    failed(message: string): void;
    // Resolves to whether the user confirmed `message`.
    confirm(message: string): Promise<boolean>;
    // Opens the character's greeting list (the Swipes dialog).
    openGreetings(avatar: string, name: string): void;
    // Pins the character in the legacy page while its editor is open; call the returned function to release it.
    hold(avatar: string): () => void;
    cardCounts: CardCounts;
    // Context size of the legacy page's current API, in tokens.
    contextSize(): number;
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
    // Image shown for a character without one.
    defaultImage: string;
    // Creates the character (`/api/characters/create`) and links its extra books, reporting failures and tags that
    // couldn't be applied. Resolves to its avatar, or null on failure.
    create(character: MadeCharacter): Promise<string | null>;
    // Opens the character's chat, as selecting it in the list does.
    openChat(avatar: string): Promise<void>;
};

// Actions on character `avatar` implemented by the rest of the app. Each runs its own dialogs (confirms, file pickers,
// popups) and reports its own failures.
export type CardActions = {
    favorite(avatar: string, fav: boolean): Promise<void>;
    rename(avatar: string, name: string): Promise<void>;
    // Confirms first, with an option to delete its chats too.
    remove(avatar: string): Promise<void>;
    exportCard(avatar: string, format: 'png' | 'json'): Promise<void>;
    duplicate(avatar: string): Promise<void>;
    toPersona(avatar: string): Promise<void>;
    openSource(avatar: string): Promise<void>;
    // Whether the card has a source link.
    hasSource(avatar: string): Promise<boolean>;
    // Prompts for a replacement card from a file or URL.
    replace(avatar: string): Promise<void>;
    importTags(avatar: string): Promise<void>;
    globalStyles(avatar: string): Promise<void>;
    nameStyle(avatar: string): Promise<void>;
    failed(message: string): void;
    // Prompts for an image, sets it as the avatar, and offers to crop it.
    uploadAvatar(avatar: string): Promise<void>;
    cropAvatar(avatar: string): Promise<void>;
    removeAvatar(avatar: string): Promise<void>;
    // Current thumbnail URL for the character.
    thumbnail(avatar: string): string;
    // `worldNames`: all world names. `extraBooks`: books the character links besides its world.
    worldNames(): string[];
    extraBooks(avatar: string): string[];
    linkWorld(avatar: string, name: string | null): Promise<void>;
    linkExtraBooks(avatar: string, books: string[]): Promise<void>;
    openWorld(name: string): void;
    openBook(avatar: string): Promise<void>;
};

// Server-side token counts for the tab's tokenizer: `COUNTED` fields in order, then each greeting in card order; null
// on failure.
export type CardCounts = (avatar: string) => Promise<number[] | null>;
