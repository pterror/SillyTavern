import type { AppNotices } from '@st/page/app';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import type { Post } from './http.ts';

// Upstream SillyTavern keeps each message's itemized prompt in the browser, with localforage: IndexedDB database
// `SillyTavern_Prompts`, object store `keyvaluepairs`, one array per chat file name. They are moved to the server,
// which attaches each to its message. What the server can't place stays in the browser and is said.

const DATABASE = 'SillyTavern_Prompts';
const STORE = 'keyvaluepairs';
const BATCH_CHATS = 200;
const BATCH_BYTES = 4 * 1024 * 1024;
/** localStorage key of the last warning shown, so that each start doesn't repeat it. */
const WARNED_KEY = 'itemized_prompts_upstream_left_out';
/**
 * localStorage key of the store's keys whose values aren't in upstream's format, as a JSON array. Nothing writes such a
 * value anymore, and reading them all took a start hundreds of ms.
 */
const UNREADABLE_KEY = 'itemized_prompts_upstream_unreadable';

type Chat = { chat_id: string; entries: unknown[] };
type Stored = { status: string; why?: string; unmatched: { entry: number; mesId: unknown; why: string }[] };

const done = <T>(request: IDBRequest<T>): Promise<T> =>
    new Promise((resolve, reject) => {
        request.onsuccess = () => {
            resolve(request.result);
        };
        request.onerror = () => {
            reject(request.error ?? new Error('IndexedDB request failed'));
        };
    });

/** Upstream's database, or null where this browser has none. */
function opened(indexedDB: IDBFactory): Promise<IDBDatabase | null> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DATABASE);
        let made = false;
        request.onupgradeneeded = () => {
            // There was none: opening made it, which is undone.
            made = true;
            request.transaction?.abort();
        };
        request.onerror = () => {
            if (made) resolve(null);
            else reject(request.error ?? new Error('IndexedDB open failed'));
        };
        request.onsuccess = () => {
            if (request.result.objectStoreNames.contains(STORE)) {
                resolve(request.result);
            } else {
                request.result.close();
                resolve(null);
            }
        };
    });
}

/** Resolves once this import, and every one started before it, is over. */
export function upstreamPromptsImport(how: { view: Window; post: Post; notices: AppNotices }): () => Promise<void> {
    const { view, post, notices } = how;
    let queue = Promise.resolve();
    let closeWarning = () => {};

    const importNow = async () => {
        const database = await opened(view.indexedDB);
        if (database === null) return;
        // oxlint-disable-next-line no-restricted-globals -- what this browser was told, like the prompts it holds
        const told = view.localStorage;
        const store = (mode: IDBTransactionMode) => database.transaction(STORE, mode).objectStore(STORE);
        const leftOut: string[] = [];
        try {
            const known = new Set(JSON.parse(told.getItem(UNREADABLE_KEY) ?? '[]') as string[]);
            const unreadable: string[] = [];
            let batch: Chat[] = [];
            let bytes = 0;
            const send = async () => {
                if (batch.length === 0) return;
                const sent = batch;
                batch = [];
                bytes = 0;
                const response = await post('/api/itemized-prompts/import-upstream', { chats: sent });
                if (!response.ok) {
                    leftOut.push(
                        ...sent.map((chat) => `${chat.chat_id}: the server couldn't store it (${response.status})`),
                    );
                    return;
                }
                const { results } = (await response.json()) as { results: Stored[] };
                for (const [index, result] of results.entries()) {
                    const chat = sent[index]!;
                    if (result.status !== 'stored') {
                        leftOut.push(`${chat.chat_id}: ${result.why}`);
                    } else if (result.unmatched.length === 0) {
                        await done(store('readwrite').delete(chat.chat_id));
                    } else {
                        const unplaced = new Set(result.unmatched.map((each) => each.entry));
                        const kept = chat.entries.filter((_, entry) => unplaced.has(entry));
                        await done(store('readwrite').put(kept, chat.chat_id));
                        for (const each of result.unmatched)
                            leftOut.push(`${chat.chat_id}, message ${String(each.mesId)}: ${each.why}`);
                    }
                }
            };
            // One at a time: the page stands still while the browser hands it a value, and all of them can be very large.
            for (const key of (await done(store('readonly').getAllKeys())) as string[]) {
                const entries: unknown = known.has(key) ? null : await done(store('readonly').get(key));
                if (!Array.isArray(entries)) {
                    unreadable.push(key);
                    leftOut.push(`${key}: not upstream's format of itemized prompts`);
                    continue;
                }
                if (entries.length === 0) continue;
                const chat: Chat = { chat_id: key, entries };
                const size = JSON.stringify(chat.entries).length;
                if (batch.length > 0 && (batch.length >= BATCH_CHATS || bytes + size > BATCH_BYTES)) await send();
                batch.push(chat);
                bytes += size;
            }
            await send();
            if (unreadable.length === 0) told.removeItem(UNREADABLE_KEY);
            else told.setItem(UNREADABLE_KEY, JSON.stringify(unreadable));
        } finally {
            database.close();
        }
        if (leftOut.length === 0) {
            closeWarning();
            told.removeItem(WARNED_KEY);
            return;
        }
        const lines = leftOut.join('\n');
        console.warn(`Upstream itemized prompts not imported:\n${lines}`);
        if (told.getItem(WARNED_KEY) === lines) return;
        closeWarning();
        told.setItem(WARNED_KEY, lines);
        closeWarning = notices.show({
            tone: 'warning',
            lasting: true,
            text: text`Some of upstream’s itemized prompts were not imported and stay in this browser: ${lines as Data}`,
        });
    };

    return () => {
        queue = queue.then(importNow, importNow);
        return queue;
    };
}
