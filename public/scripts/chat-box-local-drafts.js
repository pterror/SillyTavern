/**
 * localStorage copies of unsaved chat box text, keyed by (chat, owner, tab), each holding the text and its changes in
 * the same shape a save sends. A copy is removed once the server confirms it. Re-merging a copy the server already has
 * is a no-op, so any tab may send any copy.
 *
 * A tab writes only copies under its own tab token (`tab-session.js`; sessionStorage, so it survives reloads and a
 * duplicated tab gets a new one). Copies from closed tabs are never confirmed by them, so the next chat open from any
 * tab sends all copies (`all`).
 */

const COPY = 'ChatBoxLocalDraft:';
const INDEX = 'ChatBoxLocalDrafts';

/**
 * @typedef {import('./chat-box-draft-owner.js').DraftOwner} DraftOwner
 * @typedef {{ avatar_url: string } | { group_id: string }} ChatOf
 * @typedef {{ text: string, changes: import('./chat-box-text.js').BoxChange[], change?: string }} Copy
 * @typedef {Copy & { owner: DraftOwner, tab: string }} StoredLocalDraft
 * @typedef {{ getItem(key: string): string | null, setItem(key: string, value: string): void, removeItem(key: string): void }} CopyStorage
 */

/** @param {ChatOf} chat */
const chatId = chat => ('group_id' in chat ? `group:${chat.group_id}` : `card:${chat.avatar_url}`);

/**
 * @param {string} id
 * @returns {ChatOf | null}
 */
const chatOfId = id => (id.startsWith('group:') ? { group_id: id.slice(6) } : id.startsWith('card:') ? { avatar_url: id.slice(5) } : null);

/** @param {DraftOwner} owner */
const ownerField = owner => JSON.stringify('message' in owner ? { message: owner.message } : 'root' in owner ? { root: true } : { greeting: owner.greeting, avatar: owner.avatar });

/**
 * Wraps `storage` so that a missing or throwing store (e.g. a private window) reads as empty and ignores writes.
 * @param {() => Storage} storage
 * @returns {CopyStorage}
 */
export function guardedStorage(storage) {
    return {
        getItem(key) {
            try {
                return storage().getItem(key);
            } catch {
                return null;
            }
        },
        setItem(key, value) {
            try {
                storage().setItem(key, value);
            } catch {
                // Ignored: the box still holds the text.
            }
        },
        removeItem(key) {
            try {
                storage().removeItem(key);
            } catch {
                // Ignored.
            }
        },
    };
}

/**
 * @param {CopyStorage} storage
 * @param {string} key
 * @returns {unknown[]}
 */
function readList(storage, key) {
    try {
        const list = JSON.parse(storage.getItem(key) ?? '[]');
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

/**
 * @param {CopyStorage} storage
 * @param {string} key
 * @param {unknown[]} list
 */
function writeList(storage, key, list) {
    if (list.length) storage.setItem(key, JSON.stringify(list));
    else storage.removeItem(key);
}

/**
 * @param {CopyStorage} storage
 */
export function chatBoxLocalDrafts(storage) {
    /**
     * @param {string} chat `chatId` result
     * @param {string} field `ownerField` result
     * @param {string} tab
     */
    const keyOf = (chat, field, tab) => COPY + JSON.stringify([chat, field, tab]);

    /** @returns {[string, string, string][]} [chatId, ownerField, tab] per stored copy */
    const index = () => /** @type {[string, string, string][]} */ (readList(storage, INDEX).filter(e => Array.isArray(e) && e.length === 3 && e.every(part => typeof part === 'string')));

    /**
     * @param {string} chat
     * @param {string} field
     * @param {string} tab
     * @returns {Copy | null}
     */
    const readStored = (chat, field, tab) => {
        try {
            const copy = JSON.parse(storage.getItem(keyOf(chat, field, tab)) ?? 'null');
            return copy && typeof copy.text === 'string' && Array.isArray(copy.changes)
                ? { text: copy.text, changes: copy.changes, ...(typeof copy.change === 'string' ? { change: copy.change } : {}) }
                : null;
        } catch {
            return null;
        }
    };

    /**
     * @param {ChatOf} chat
     * @param {DraftOwner} owner
     * @param {string} tab
     * @returns {Copy | null}
     */
    const read = (chat, owner, tab) => readStored(chatId(chat), ownerField(owner), tab);

    /**
     * @param {ChatOf} chat
     * @param {DraftOwner} owner
     * @param {string} tab
     */
    const remove = (chat, owner, tab) => {
        const [id, field] = [chatId(chat), ownerField(owner)];
        storage.removeItem(keyOf(id, field, tab));
        writeList(storage, INDEX, index().filter(([c, f, t]) => !(c === id && f === field && t === tab)));
    };

    /**
     * @param {ChatOf} chat
     * @param {DraftOwner} owner
     * @param {string} tab
     * @param {Copy} copy
     */
    const write = (chat, owner, tab, copy) => {
        const [id, field] = [chatId(chat), ownerField(owner)];
        storage.setItem(keyOf(id, field, tab), JSON.stringify(copy));
        const kept = index();
        if (!kept.some(([c, f, t]) => c === id && f === field && t === tab)) writeList(storage, INDEX, [...kept, [id, field, tab]]);
    };

    return {
        write,
        read,
        remove,
        /**
         * @returns {(StoredLocalDraft & { chat: ChatOf })[]} all copies, across chats and tabs
         */
        all() {
            return index().flatMap(([id, field, tab]) => {
                const chat = chatOfId(id);
                const copy = chat ? readStored(id, field, tab) : null;
                if (!chat || !copy) return [];
                try {
                    return [{ chat, owner: JSON.parse(field), tab, ...copy }];
                } catch {
                    return [];
                }
            });
        },
        /**
         * Removes the copy only if its text equals `text`, the saved text; a copy edited since stays to be resent.
         * @param {ChatOf} chat
         * @param {DraftOwner} owner
         * @param {string} tab
         * @param {string} text
         */
        confirm(chat, owner, tab, text) {
            if (read(chat, owner, tab)?.text === text) remove(chat, owner, tab);
        },
        /**
         * @param {ChatOf} chat a deleted chat
         */
        dropChat(chat) {
            const id = chatId(chat);
            const kept = index();
            for (const [c, f, t] of kept) if (c === id) storage.removeItem(keyOf(c, f, t));
            writeList(storage, INDEX, kept.filter(([c]) => c !== id));
        },
        /**
         * Renames this tab's copy to `${tab}~${n}` so the box's next write doesn't overwrite it; it is sent unchanged.
         * @param {ChatOf} chat
         * @param {DraftOwner} owner
         * @param {string} tab
         */
        setApart(chat, owner, tab) {
            const copy = read(chat, owner, tab);
            if (!copy) return;
            const [id, field] = [chatId(chat), ownerField(owner)];
            const taken = new Set(index().filter(([c, f]) => c === id && f === field).map(([, , t]) => t));
            let n = 1;
            while (taken.has(`${tab}~${n}`)) n++;
            write(chat, owner, `${tab}~${n}`, copy);
            remove(chat, owner, tab);
        },
    };
}
