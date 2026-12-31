import type { Data } from '@st/protocol/text';
import type { Crop, Lorebook } from '../protocol.ts';

// What is done to the character with id `character`. Each asks what it has to, and rejects with why it failed, a Text.
export type CardActions = {
    favorite(character: string, fav: boolean): Promise<void>;
    rename(character: string, name: string): Promise<void>;
    // Asks what goes along if it is or was in any states, and offers Undo.
    remove(character: string): Promise<void>;
    exportCard(character: string, name: string, format: 'png' | 'webp' | 'jpeg' | 'json'): Promise<void>;
    duplicate(character: string): Promise<void>;
    putInPersonas(character: string): Promise<void>;
    openSource(character: string): Promise<void>;
    // With a card from a file or a URL.
    replace(character: string): Promise<void>;
    globalStyles(character: string): Promise<void>;
    changePicture(character: string): Promise<void>;
    cropPicture(character: string): Promise<void>;
    removePicture(character: string): Promise<void>;
    // By id; null: none.
    linkLorebook(character: string, lorebook: string | null): Promise<void>;
    linkLorebooks(character: string, lorebooks: readonly string[]): Promise<void>;
};

// What the editor of one page tab takes from the rest of the app. Those that resolve to a string: to why it failed, or
// null.
export type Ports = {
    actions: CardActions;
    // Asks what to show of `image` (a URL), now `crop`. Null: it stays as it is.
    askCrop(image: string, crop: Crop | null): Promise<{ crop: Crop | null } | null>;
    // All the user's.
    lorebooks(): readonly Lorebook[];
    openLorebook(lorebook: string): void;
    // Opens the character's greeting list (the Swipes dialog).
    openGreetings(character: string, name: Data): void;
    // Shows the character's greeting `id` in the messages tab used last, and goes to that tab.
    showGreeting(character: string, id: number): Promise<string | null>;
    openNameStyle(character: string): Promise<string | null>;
    openUsageStats(character: string): Promise<string | null>;
    // Shows the whole picture, or puts it away.
    showPicture(character: string, name: string): void;
    // Opens the latest message where the character is.
    openLast(character: string): Promise<string | null>;
    // Opens everything the character is or was in.
    openHistory(character: string): Promise<string | null>;
    // Starts with the character.
    begin(character: string): Promise<string | null>;
    // The animated-thumbnails setting, as the character list follows it.
    animated(): boolean;
};
