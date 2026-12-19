import { isRejection, sanitizeDeclaration, storedNameStyle } from '@st/name-styles/name-style';
import { NAME_STYLE_FIELD, TAG_KEY_PREFIX } from './library-codes.js';

// Upstream tag colors: `color` is the chip background, `color2` the text.
const COLOR_PROPERTIES = Object.freeze({ color: 'background-color', color2: 'color' });

export const TAG_COLOR_KEYS = Object.freeze(Object.keys(COLOR_PROPERTIES));

// Legacy fields holding upstream colors before they moved into the tag's name style.
export const TAG_COLOR_FIELDS = Object.freeze(TAG_COLOR_KEYS.map(key => `${TAG_KEY_PREFIX}${key}`));

/**
 * Writes non-empty `color`/`color2` into the rest layer of the tag's name style. `over`: true replaces existing
 * declarations (a new write); false only fills unset properties (legacy values). Tags have no world, so only app fonts
 * are allowed.
 * @param {unknown} stored stored name style
 * @param {Record<string, unknown>} colors `color` and/or `color2`
 * @param {{ over: boolean }} how
 * @returns {{ nameStyle: unknown, rejected: number }} `nameStyle` is `stored` itself if unchanged; `rejected`: count of
 * declarations the sanitizer dropped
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
 * Name style after writing `tag`: legacy stored colors fill in first, then `tag`'s colors override.
 * @param {import('./entity-values.js').StoredEntity | null} stored
 * @param {Record<string, unknown>} tag
 * @returns {{ nameStyle: unknown, changed: boolean, rejected: number }} `changed`: differs from stored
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
 * @returns {Record<string, unknown>} `tag` without `color`/`color2`
 */
export function withoutTagColors(tag) {
    const rest = { ...tag };
    for (const key of TAG_COLOR_KEYS) delete rest[key];
    return rest;
}
