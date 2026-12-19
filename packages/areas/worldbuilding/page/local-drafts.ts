import type { EntryVersion } from '../protocol.ts';

// Local copies of an entry's text until the server confirms it: written before each save and while a conflict is open,
// with the version they were written against, so a copy can be resent as a save. Each tab writes only copies under its
// own token; a closed tab never confirms its copies, so the next tab to open the entry resends all copies of it.

export type TextField = 'text' | 'title';
export type CopyOf = { book: string; entry: string; field: TextField };
export type Copy = { text: string; version: EntryVersion };
export type StoredLocalDraft = CopyOf & Copy & { key: string };

const PREFIX = 'WbEntryLocalDraft:';
const TAB = 'WbEntryLocalDraftTab';

const local = (): Storage | null => {
    try {
        return window.localStorage;
    } catch {
        return null;
    }
};

const read = (key: string): string | null => {
    try {
        return local()?.getItem(key) ?? null;
    } catch {
        return null;
    }
};

const write = (key: string, value: string): void => {
    try {
        local()?.setItem(key, value);
    } catch {
        // Storage unavailable or full; the page still holds the text.
    }
};

const remove = (key: string): void => {
    try {
        local()?.removeItem(key);
    } catch {
        // Best effort.
    }
};

// `crypto.randomUUID` exists only in secure contexts; plain HTTP on a LAN address lacks it.
function randomId(): string {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

// Kept in sessionStorage so it survives a reload. A duplicated tab inherits it, which only shares copies both would
// resend anyway.
function tabToken(): string {
    try {
        const kept = window.sessionStorage.getItem(TAB);
        if (kept !== null) return kept;
        const made = randomId();
        window.sessionStorage.setItem(TAB, made);
        return made;
    } catch {
        return 'tab';
    }
}

const keyOf = ({ book, entry, field }: CopyOf, owner: string) => PREFIX + JSON.stringify([book, entry, field, owner]);

const parsed = (key: string): StoredLocalDraft | null => {
    try {
        const [book, entry, field] = JSON.parse(key.slice(PREFIX.length)) as unknown[];
        const copy = JSON.parse(read(key) ?? 'null') as Partial<Copy> | null;
        if (typeof book !== 'string' || typeof entry !== 'string' || (field !== 'text' && field !== 'title'))
            return null;
        if (!copy || typeof copy.text !== 'string' || typeof copy.version !== 'string') return null;
        return { book, entry, field, text: copy.text, version: copy.version, key };
    } catch {
        return null;
    }
};

export const localDrafts = {
    keep(of: CopyOf, copy: Copy): void {
        write(keyOf(of, tabToken()), JSON.stringify(copy));
    },
    // The server has `text`: drops this tab's copy only if it is still exactly `text`.
    confirm(of: CopyOf, text: string): void {
        const key = keyOf(of, tabToken());
        if (parsed(key)?.text === text) remove(key);
    },
    // Detaches this tab's current copy so the next write doesn't overwrite it; it is resent as is.
    setApart(of: CopyOf): void {
        const key = keyOf(of, tabToken());
        const kept = read(key);
        if (kept === null) return;
        write(keyOf(of, `${tabToken()}/${randomId()}`), kept);
        remove(key);
    },
    of(book: string, entry: string): StoredLocalDraft[] {
        const storage = local();
        if (!storage) return [];
        const keys: string[] = [];
        try {
            for (let at = 0; at < storage.length; at++) {
                const key = storage.key(at);
                if (key?.startsWith(PREFIX) === true) keys.push(key);
            }
        } catch {
            return [];
        }
        return keys.flatMap((key) => {
            const copy = parsed(key);
            return copy && copy.book === book && copy.entry === entry ? [copy] : [];
        });
    },
    drop(copy: StoredLocalDraft): void {
        remove(copy.key);
    },
};
