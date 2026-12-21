import type { Placement } from '@st/kit';
import type { Data } from '@st/protocol/text';

/** A tag's folder type, as tags store it. */
export type Folder = 'NONE' | 'OPEN' | 'CLOSED';

/**
 * A tag as the manager lists it. `thing`: whose name style draws its name (unset while it's being created). `count`:
 * the characters and groups it's on, `approximate` when the server counted only some. `pinned`: created or renamed
 * here and listed first, wherever its own place in the list is. `personal`: its uses are personal by default (else
 * public: written into the character's card).
 */
export type Row = {
    id: string;
    name: Data;
    thing: string | undefined;
    count: number;
    approximate: boolean;
    pinned: boolean;
    hidden: boolean;
    personal: boolean;
    folder: Folder;
};

export type Sort = 'manual' | 'alphabetical' | 'by_entries';

/**
 * `status`: '' while more may follow, `paused` when the server's work cap found nothing in a few reads (the person
 * asks to keep looking), `end` when every row is loaded.
 */
export type ManagerView = {
    rows: Row[];
    sort: Sort;
    search: string;
    status: '' | 'loading' | 'failed' | 'paused' | 'end';
};

/** What the tag controller does for the manager; each edit's promise rejects, with why, if it wasn't stored. */
export type ManagerPorts = {
    move(this: void, id: string, placement: Placement): Promise<void>;
    search(this: void, value: string): void;
    sort(this: void, value: Sort): void;
    /** `after`: the rows after the loaded ones; `reload`: from the start. */
    read(this: void, kind: 'after' | 'reload'): void;
    rename(this: void, id: string, name: string): Promise<void>;
    folder(this: void, id: string, folder: Folder): Promise<void>;
    hide(this: void, id: string, hidden: boolean): Promise<void>;
    personal(this: void, id: string, personal: boolean): Promise<void>;
    openNameStyle(this: void, id: string): Promise<void>;
    remove(this: void, id: string): Promise<void>;
    /** Resolves to the new tag's id, or null if none was made. */
    create(this: void): Promise<string | null>;
    backup(this: void): Promise<void>;
    restore(this: void): Promise<void>;
    prune(this: void): Promise<void>;
};

/** A tag on a character or group, or offered for one. */
export type TagName = { id: string; name: Data; thing: string | undefined };

/**
 * How a character uses one of its tags: `public` (written into its card) or personal, `switched` from the tag's
 * default on this character.
 */
export type TagUse = { public: boolean; switched: boolean };
