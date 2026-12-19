import { isSystemChatItem } from '../public/scripts/core-chat-predicates.js';
import { timedEffectHash } from './world-info/candidate-resolution.js';
import { bookKey } from './world-info-keys.js';

export const TIMED_EFFECTS_KEY = 'timedWorldInfo';

/** @type {readonly string[]} */
export const SETTABLE_TIMED_EFFECTS = ['sticky', 'cooldown'];

/**
 * @param {Record<string, any>[]} messages
 */
export function scannedMessageCount(messages) {
    return messages.filter(message => !isSystemChatItem(message)).length;
}

/**
 * @param {string} book
 * @param {Record<string, any>} entry book-file entry; `entry.uid` is used
 */
export function timedEffectKey(book, entry) {
    return `${book}.${entry.uid}`;
}

/**
 * @param {Record<string, unknown>} chatMetadata
 * @param {string} effect
 * @param {string} key
 * @returns {import('./world-info/timed-effects.js').TimedEffect | null}
 */
export function timedEffectOf(chatMetadata, effect, key) {
    const effects = /** @type {Record<string, any>} */ (chatMetadata[TIMED_EFFECTS_KEY] ?? {})[effect];
    const found = effects && typeof effects === 'object' ? effects[key] : null;
    return found && typeof found === 'object' ? found : null;
}

/**
 * @param {Record<string, unknown>} chatMetadata
 * @param {object} p
 * @param {string} p.book
 * @param {Record<string, any>} p.entry book-file entry; `entry[effect]` is the duration in messages
 * @param {string} p.effect
 * @param {boolean} p.active
 * @param {number} p.start current {@link scannedMessageCount}
 */
export function withTimedEffect(chatMetadata, { book, entry, effect, active, start }) {
    const stored = chatMetadata[TIMED_EFFECTS_KEY];
    const all = stored && typeof stored === 'object' && !Array.isArray(stored) ? /** @type {Record<string, any>} */ ({ ...stored }) : {};
    const effects = all[effect] && typeof all[effect] === 'object' ? { ...all[effect] } : {};
    const key = timedEffectKey(book, entry);
    delete effects[key];
    if (active) effects[key] = { hash: timedEffectHash(bookKey(book), entry), start, end: start + Number(entry[effect]), protected: false };
    return { ...all, [effect]: effects };
}
