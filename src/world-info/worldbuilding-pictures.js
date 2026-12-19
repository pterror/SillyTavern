import { storedImageUrl } from '@st/name-styles/name-style';

/**
 * Replaces each entry card's picture id in `root` with its URL.
 * @template T
 * @param {T} root
 * @returns {T}
 */
export function withPictureUrls(root) {
    /** @param {unknown} part */
    const walk = part => {
        if (Array.isArray(part)) {
            part.forEach(walk);
            return;
        }
        if (typeof part !== 'object' || part === null) return;
        const cell = /** @type {Record<string, unknown>} */ (part);
        if (cell.cell === 'entry' && typeof cell.picture === 'string') cell.picture = storedImageUrl(cell.picture);
        Object.values(cell).forEach(walk);
    };
    walk(root);
    return root;
}
