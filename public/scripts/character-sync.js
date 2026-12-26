import { characterBasename } from './character-filename.js';
import { characters, charactersStore } from './character-store.js';
import { eventSource, event_types } from './events.js';
import { t } from './i18n.js';
import { getRequestHeaders } from './request-headers.js';
import { delay } from './utils.js';
import { takeAuxBooks } from './world-links.js';

// Keeps the few characters that old code holds in charactersStore as the server has them.

/**
 * @param {string} id
 * @returns {Promise<Character | null | undefined>} null: there is none; undefined: it couldn't be read
 */
export async function readCharacter(id) {
    const response = await fetch('/api/characters/get', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ character: id }),
    });
    if (response.status === 404) return null;
    if (!response.ok) return undefined;
    const { extra_books, ...character } = await response.json();
    takeAuxBooks(characterBasename(character.avatar), extra_books);
    character.chat = character.chat ? String(character.chat) : '';
    character.shallow = false;
    return character;
}

/**
 * Reads a cached character again.
 * @param {string} id
 * @returns {Promise<boolean>}
 */
export async function getOneCharacter(id) {
    if (!charactersStore.has(id)) return false;
    const character = await readCharacter(id);
    if (!character || !charactersStore.has(id)) return false;
    charactersStore.update(id, character);
    return true;
}

/**
 * @param {Character} character
 * @returns {Promise<void>}
 */
export function characterSaved(character) {
    return eventSource.emit(event_types.CHARACTER_EDITED, { detail: { character } });
}

/**
 * @param {Character|undefined} character
 * @returns {string} where it was downloaded from, '' if that isn't known
 */
export function getCharacterSource(character) {
    const extensions = character?.data?.extensions;
    if (!extensions) return '';
    if (extensions.chub?.full_path) return `https://chub.ai/characters/${extensions.chub.full_path}`;
    if (extensions.pygmalion_id) return `https://pygmalion.chat/${extensions.pygmalion_id}`;
    if (extensions.github_repo) return `https://github.com/${extensions.github_repo}`;
    if (extensions.source_url) return extensions.source_url;
    const risu = extensions.risuai?.source;
    if (Array.isArray(risu) && typeof risu[0] === 'string' && risu[0].startsWith('risurealm:')) {
        return `https://realm.risuai.net/character/${risu[0].split(':')[1]}`;
    }
    if (extensions.perchance_data?.slug) return `https://perchance.org/ai-character-chat?data=${extensions.perchance_data.slug}`;
    return '';
}

/** @type {number | null} */
let changesSeq = null;

/** @param {number} seq */
export function startLibraryChangesAt(seq) {
    if (changesSeq === null && Number.isFinite(seq)) changesSeq = seq;
}

const SYNC_REQUEST_TIMEOUT_MS = 60000;

/**
 * @param {number} sinceSeq
 * @returns {Promise<{seq: number, changes: {id: string, op: 'upsert'|'delete', type: 'character' | 'history', revision?: string}[], hasMore: boolean}>}
 */
async function fetchChangesPage(sinceSeq) {
    const response = await fetch('/api/characters/changes', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ sinceSeq, revisions: true }),
        signal: AbortSignal.timeout(SYNC_REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`/api/characters/changes failed: ${response.statusText}`);
    return response.json();
}

/** @returns {Promise<boolean>} whether a cached character changed */
async function syncCached() {
    if (changesSeq === null) return false;
    let seq = changesSeq;
    /** @type {Map<string, 'upsert' | 'delete'>} */
    const changed = new Map();
    for (let hasMore = true; hasMore;) {
        const page = await fetchChangesPage(seq);
        for (const { id, op, type, revision } of page.changes) {
            if (type !== 'character' || !charactersStore.has(id)) continue;
            if (op === 'upsert' && revision && charactersStore.get(id)?.card_revision === revision) changed.delete(id);
            else changed.set(id, op);
        }
        seq = Math.max(seq, page.seq);
        hasMore = page.hasMore;
    }
    const deleted = new Set();
    for (const [id, op] of changed) {
        const read = op === 'delete' ? null : await readCharacter(id);
        if (read === null) deleted.add(id);
        else if (read && charactersStore.has(id)) charactersStore.update(id, read);
    }
    if (deleted.size > 0) characters.splice(0, characters.length, ...characters.filter(character => !deleted.has(character.id)));
    changesSeq = Math.max(changesSeq, seq);
    return changed.size > 0;
}

const SYNC_RETRY_DELAYS_MS = [1000, 3000, 8000];

/** Brings the cached characters up to date; says so if it can't. */
export async function syncCharacters() {
    for (let attempt = 0; ; attempt++) {
        try {
            if (await syncCached()) charactersStore.reset();
            return;
        } catch (error) {
            console.warn(`Character sync failed (attempt ${attempt + 1}):`, error);
            const retryDelay = SYNC_RETRY_DELAYS_MS[attempt];
            if (retryDelay === undefined) {
                toastr.error(
                    t`Could not read what changed in characters. Check your connection and refresh the page to retry.`,
                    t`Character sync failed`,
                    { timeOut: 0, extendedTimeOut: 0, preventDuplicates: true },
                );
                return;
            }
            await delay(retryDelay);
        }
    }
}
