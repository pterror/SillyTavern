import { localforage } from '../lib.js';
import { getRequestHeaders } from './request-headers.js';
import { event_types, eventSource } from './events.js';
import { t } from './i18n.js';
import { registerDebugFunction } from './power-user.js';
import { getTokenizerState } from './tokenizers.js';
import { escapeHtml } from './utils.js';

/**
 * @param {string} route
 * @param {object} body
 * @returns {Promise<Response>}
 */
function post(route, body) {
    return fetch(`/api/itemized-prompts/${route}`, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
}

async function clearItemizedPrompts() {
    try {
        const response = await post('clear', {});
        if (!response.ok) throw new Error(`clearItemizedPrompts: HTTP ${response.status}`);
    } catch (error) {
        console.error('Error clearing itemized prompts', error);
        toastr.error(t`The prompt breakdowns couldn't be deleted.`);
    }
}

const UPSTREAM_STORE = 'SillyTavern_Prompts';
const UPSTREAM_BATCH_CHATS = 200;
const UPSTREAM_BATCH_BYTES = 4 * 1024 * 1024;
const UPSTREAM_WARNED_KEY = 'itemized_prompts_upstream_left_out';

/** @type {Promise<void>} Tail of the import queue; imports run one at a time. */
let importingUpstream = Promise.resolve();

/** @type {JQuery<HTMLElement> | null} Open toast listing entries the last import skipped. */
let leftOutWarning = null;

/**
 * Imports upstream itemized prompts from this browser's localforage into the server, after any running import.
 * Entries that fail stay in the browser and are listed in a toast, replaced by each later import's.
 * @returns {Promise<void>}
 */
export function importUpstreamItemizedPrompts() {
    importingUpstream = importingUpstream.then(importUpstreamNow, importUpstreamNow);
    return importingUpstream;
}

async function importUpstreamNow() {
    const storage = localforage.createInstance({ name: UPSTREAM_STORE });
    /** @type {{ chat_id: string, entries: object[] }[]} */
    const chats = [];
    /** @type {string[]} */
    const leftOut = [];
    try {
        await storage.iterate((value, chatId) => {
            if (Array.isArray(value)) {
                if (value.length) chats.push({ chat_id: chatId, entries: value });
            } else {
                leftOut.push(t`${chatId}: not upstream's format of itemized prompts, kept in this browser`);
            }
        });
    } catch (error) {
        console.warn('[itemized-prompts] reading upstream localforage store failed', error);
        return;
    }
    let batch = [];
    let bytes = 0;
    const send = async () => {
        if (!batch.length) return;
        const sent = batch;
        batch = [];
        bytes = 0;
        const response = await post('import-upstream', { state: getTokenizerState(), chats: sent });
        if (!response.ok) {
            leftOut.push(...sent.map(c => t`${c.chat_id}: the server couldn't store it (${response.status}), kept in this browser`));
            return;
        }
        const { results } = await response.json();
        for (const [i, r] of results.entries()) {
            const chat = sent[i];
            if (r.status !== 'stored') {
                leftOut.push(t`${chat.chat_id}: ${r.why}, kept in this browser`);
                continue;
            }
            if (!r.unmatched.length) {
                await storage.removeItem(chat.chat_id);
                continue;
            }
            const unplaced = new Set(r.unmatched.map((/** @type {{ entry: number }} */ u) => u.entry));
            await storage.setItem(chat.chat_id, chat.entries.filter((_, j) => unplaced.has(j)));
            for (const u of r.unmatched) leftOut.push(t`${chat.chat_id}, message ${String(u.mesId)}: ${u.why}, kept in this browser`);
        }
    };
    for (const chat of chats) {
        const size = JSON.stringify(chat.entries).length;
        if (batch.length && (batch.length >= UPSTREAM_BATCH_CHATS || bytes + size > UPSTREAM_BATCH_BYTES)) await send();
        batch.push(chat);
        bytes += size;
    }
    await send();
    if (!leftOut.length) {
        localStorage.removeItem(UPSTREAM_WARNED_KEY);
        if (leftOutWarning) toastr.clear(leftOutWarning);
        leftOutWarning = null;
        return;
    }
    const text = leftOut.join('\n');
    console.warn(`[itemized-prompts] upstream itemized prompts not imported:\n${text}`);
    if (localStorage.getItem(UPSTREAM_WARNED_KEY) === text) return;
    localStorage.setItem(UPSTREAM_WARNED_KEY, text);
    const lines = leftOut.map(line => escapeHtml(line)).join('<br>');
    if (leftOutWarning?.[0]?.isConnected) {
        leftOutWarning.find('.toast-message').html(lines);
        return;
    }
    leftOutWarning = toastr.warning(lines, t`Some of upstream's itemized prompts weren't imported`, {
        escapeHtml: false, timeOut: 0, extendedTimeOut: 0, closeButton: true,
    });
}

export function initItemizedPrompts() {
    eventSource.on(event_types.APP_READY, () => {
        importUpstreamItemizedPrompts().catch(error => console.warn('[itemized-prompts] importUpstreamItemizedPrompts failed', error));
    });

    registerDebugFunction('clearPrompts', 'Delete itemized prompts', 'Deletes every stored prompt breakdown.', async () => {
        await clearItemizedPrompts();
        toastr.info('Itemized prompts deleted.');
    });
}
