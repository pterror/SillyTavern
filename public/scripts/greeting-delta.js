import { getStringHash } from './hash-utils.js';

/** Apply a structural greeting change only to the revision it was based on.
 * @param {any} card
 * @param {any} payload
 * @returns {any | null} null requests an explicit refresh
 */
export function greetingDeltaSnapshot(card, payload) {
    if (!card || !payload.revision || !payload.base_revision) return null;
    const { delta } = payload;
    const ids = card.ids.slice();
    const texts = card.texts.slice();
    const hashes = card.hashes?.slice() ?? texts.map(text => getStringHash(JSON.stringify(text)));
    const snapshot = () => ({ greetings: texts, ids, hashes, default_position: delta.default_position, revision: payload.revision, delta: true });
    if (card.revision === payload.revision) return snapshot();
    if (card.revision !== payload.base_revision) return null;
    const at = ids.indexOf(delta.id);
    switch (delta.op) {
        case 'add':
            if (at >= 0 || !Number.isInteger(delta.position) || delta.position < 0 || delta.position > ids.length) return null;
            ids.splice(delta.position, 0, delta.id);
            texts.splice(delta.position, 0, delta.text);
            hashes.splice(delta.position, 0, delta.hash);
            break;
        case 'delete':
            if (at < 0) return null;
            ids.splice(at, 1); texts.splice(at, 1); hashes.splice(at, 1);
            break;
        case 'move': {
            if (at < 0 || !ids.includes(delta.target)) return null;
            const [id] = ids.splice(at, 1);
            const [text] = texts.splice(at, 1);
            const [hash] = hashes.splice(at, 1);
            const to = ids.indexOf(delta.target) + (delta.side === 'after' ? 1 : 0);
            ids.splice(to, 0, id); texts.splice(to, 0, text); hashes.splice(to, 0, hash);
            break;
        }
        case 'default':
        case 'undefault': break;
        default: return null;
    }
    return snapshot();
}
