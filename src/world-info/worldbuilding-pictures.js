import { storedImageUrl } from '@st/name-styles/name-style';

/**
 * Every entry card in `read` with its picture's id as the picture's URL.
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
