import { isRejection, sanitizeDeclaration, storedNameStyle } from '@st/name-styles/name-style';
import { NAME_STYLE_FIELD, TAG_KEY_PREFIX } from './library-codes.js';

// Upstream's formatting of a tag: `color` paints its chip, `color2` its text.
const COLOR_PROPERTIES = Object.freeze({ color: 'background-color', color2: 'color' });

export const TAG_COLOR_KEYS = Object.freeze(Object.keys(COLOR_PROPERTIES));

// The fields upstream's colors were stored in before a tag's look held them.
export const TAG_COLOR_FIELDS = Object.freeze(TAG_COLOR_KEYS.map(key => `${TAG_KEY_PREFIX}${key}`));

/**
 * A tag's look with upstream's colors in its rest layer: each of `color` and `color2` that is a non-empty text becomes
 * a declaration; `over` says whether it replaces one the look sets (a value written now) or only fills a property the
 * look leaves unset (a value stored before the look was). A tag has no world, so only the app's fonts are allowed.
 * @param {unknown} stored the tag's look as stored
 * @param {Record<string, unknown>} colors holding `color` and `color2`, either or both
 * @param {{ over: boolean }} how
 * @returns {{ nameStyle: unknown, rejected: number }} `nameStyle`: `stored` itself when no declaration changes it; `rejected`: the
 * declarations the sanitizer didn't let in
 */
export function tagColorsIntoNameStyle(stored, colors, { over }) {
    const nameStyle = storedNameStyle(stored, new Set()).nameStyle ?? {};
    const layer = new Map((nameStyle.rest ?? []).map(d => [d.property, d.value]));
    let changed = false;
    let rejected = 0;
    for (const [key, property] of Object.entries(COLOR_PROPERTIES)) {
        const value = colors[key];
        if (typeof value !== 'string' || value.trim() === '' || (!over && layer.has(property))) continue;
        const checked = sanitizeDeclaration(property, value, new Set());
        if (isRejection(checked)) {
            rejected++;
            continue;
        }
        if (layer.get(checked.property) === checked.value) continue;
        layer.delete(checked.property);
        layer.set(checked.property, checked.value);
        changed = true;
    }
    if (!changed) return { nameStyle: stored, rejected };
    return { nameStyle: { ...nameStyle, rest: [...layer].map(([property, value]) => ({ property, value })) }, rejected };
}

/**
 * The look a write of `tag` leaves the stored tag with: the colors still in its old fields go under its look, then the
 * colors `tag` carries over it.
 * @param {import('./entity-values.js').StoredEntity | null} stored
 * @param {Record<string, unknown>} tag
 * @returns {{ nameStyle: unknown, changed: boolean, rejected: number }} `changed`: the look isn't the one stored
 */
export function tagNameStyleForWrite(stored, tag) {
    const valueOf = (/** @type {string} */ field) => {
        const json = stored?.values.find(v => v.field === field)?.json;
        return json === undefined || json === '' ? undefined : JSON.parse(json);
    };
    const before = valueOf(NAME_STYLE_FIELD);
    const kept = tagColorsIntoNameStyle(before, Object.fromEntries(TAG_COLOR_KEYS.map((key, i) => [key, valueOf(TAG_COLOR_FIELDS[i])])), { over: false });
    const written = tagColorsIntoNameStyle(kept.nameStyle, tag, { over: true });
    return { nameStyle: written.nameStyle, changed: written.nameStyle !== before, rejected: kept.rejected + written.rejected };
}

/**
 * @param {Record<string, unknown>} tag
 * @returns {Record<string, unknown>} its fields but upstream's colors
 */
export function withoutTagColors(tag) {
    const rest = { ...tag };
    for (const key of TAG_COLOR_KEYS) delete rest[key];
    return rest;
}
