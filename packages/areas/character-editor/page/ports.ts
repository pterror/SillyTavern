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
// edit, and its undo and redo keys run `undo` and `redo`.
export type EditorOptions = {
    avatar: string;
    kind: 'notes' | 'literal' | 'greeting';
    label: string;
    placeholder: string;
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
};
