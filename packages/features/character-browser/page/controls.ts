import type { TagChip as FolderChip } from '@st/page/tags';
import type { Condition, Filters } from '../protocol.ts';

export type { Bound, Condition } from '../protocol.ts';
export type FilterView = Filters;
export type Tag = { id: string; name: string; thing?: string };
export type TagChip = Tag & { icon: string; className: string; title: string; state: string; action: boolean };
export type TagBarView = {
    tags: TagChip[];
    folders: FolderChip[];
    visible: boolean;
    more: boolean;
};
export type SavedState = {
    current: string | null;
    name: string;
    dirty: boolean;
    // Another one was chosen, and what was changed isn't saved.
    pending: boolean;
    open: boolean;
    filter: string;
    views: { id: string; name: string }[];
    folders: Tag[];
    more: boolean;
    moreFolders: boolean;
};
export type SearchView = { view: FilterView; sort: string; searchSort: boolean; random: boolean };
export type SavedPorts = {
    open(): Promise<void>;
    close(): void;
    choose(id: string | null): void;
    search(term: string): Promise<void>;
    more(folders: boolean): Promise<void>;
    save(name?: string): Promise<void>;
    discard(): void;
    keep(): void;
    rename(id: string, name: string): Promise<void>;
    remove(id: string): Promise<void>;
    move(id: string, direction: 1 | -1): Promise<void>;
};
export type ControlPorts = {
    change(view: FilterView, typing: boolean): void;

    // Null: they could not be read.
    searchTags(term: string): Promise<readonly Tag[] | null>;
    // `deleted`: it is gone.
    tagNames(ids: string[]): Promise<(Tag & { deleted?: boolean })[]>;
    sort(value: string): void;
    reroll(): void;
    tagAction(id: string, event: MouseEvent): void;
    moreTags(): void;
    removeFolder(this: void, id: string): void;
    clearFolders(this: void): void;
    saved: SavedPorts;
};

export type Controls = {
    search: () => SearchView | null;
    tags: () => TagBarView;
    saved: () => SavedState;
};

/** `prefix` keeps ids unique when several lists render at once. */
export const elementId = (prefix: string, name: string): string => `${prefix}-${name}`;
