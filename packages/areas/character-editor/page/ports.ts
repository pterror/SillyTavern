import type { Edited, TextPort } from './writer.ts';

// The field's tab shown: the setting `char_info/tab`, the tab's own (`watch` hears another value it resolves to).
export type FieldTab = {
    get(): unknown;
    set(tab: string): void;
    watch(take: (tab: unknown) => void): () => void;
    refresh(): Promise<void>;
};

// What the page asks of the old page for a field's editor: the shared editor (chat-text/editor.js) over `text`,
// drawn as the field's kind of card text, its macros filled in for the character `avatar`; it calls `edited` after each
// edit, and its undo and redo keys run `undo` and `redo`. `find`: whether it has find and replace.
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
    // Asks the person to confirm `message`; whether they did.
    confirm(message: string): Promise<boolean>;
    // Opens the list of the character's greetings (the Swipes dialog).
    openGreetings(avatar: string, name: string): void;
    // Holds the character in the old page while its editor is open; the returned function lets it go.
    hold(avatar: string): () => void;
    cardCounts: CardCounts;
    // The context size of the API the old page uses now, in tokens.
    contextSize(): number;
    actions: CardActions;
};

// What the page does to the character `avatar` through the rest of the app. Each runs its own dialogs (confirms,
// file pickers, popups) and tells of a failure itself.
export type CardActions = {
    favorite(avatar: string, fav: boolean): Promise<void>;
    rename(avatar: string, name: string): Promise<void>;
    // Asks to confirm, with the choice to delete its chats too.
    remove(avatar: string): Promise<void>;
    exportCard(avatar: string, format: 'png' | 'json'): Promise<void>;
    duplicate(avatar: string): Promise<void>;
    toPersona(avatar: string): Promise<void>;
    openSource(avatar: string): Promise<void>;
    // Whether the card names a source to open.
    hasSource(avatar: string): Promise<boolean>;
    // Asks for a card, from a file or a URL, to replace the character with.
    replace(avatar: string): Promise<void>;
    importTags(avatar: string): Promise<void>;
    globalStyles(avatar: string): Promise<void>;
    nameStyle(avatar: string): Promise<void>;
    failed(message: string): void;
    // Picks an image, makes it the avatar, and offers to crop it.
    uploadAvatar(avatar: string): Promise<void>;
    cropAvatar(avatar: string): Promise<void>;
    removeAvatar(avatar: string): Promise<void>;
    // The image the app shows for the character now.
    thumbnail(avatar: string): string;
    // The worlds' names, and the names of the extra books the character links besides its world.
    worldNames(): string[];
    extraBooks(avatar: string): string[];
    linkWorld(avatar: string, name: string | null): Promise<void>;
    linkExtraBooks(avatar: string, books: string[]): Promise<void>;
    openWorld(name: string): void;
    openBook(avatar: string): Promise<void>;
};

// The card's token counts as the server counts them for the tab's tokenizer, in `COUNTED`'s order then each greeting's
// in the card's order; null when they couldn't be counted.
export type CardCounts = (avatar: string) => Promise<number[] | null>;
