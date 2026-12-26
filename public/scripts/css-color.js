// Shared by the page and the server (settings-compat.js), so dependency-free.

/**
 * sRGB channels 0–255 and alpha 0–1 of a hex, rgb() or rgba() color (commas, spaces or a slash before alpha;
 * percentages allowed); null for any other form.
 * @param {unknown} color
 * @returns {[number, number, number, number] | null}
 */
export function channelsOf(color) {
    if (typeof color !== 'string') return null;
    const value = color.trim();
    const hex = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(value)?.[1];
    if (hex !== undefined) {
        const pairs = hex.length <= 4 ? hex.split('').map(digit => digit + digit) : (hex.match(/../g) ?? []);
        const [r = 0, g = 0, b = 0, a = 255] = pairs.map(pair => parseInt(pair, 16));
        return [r, g, b, a / 255];
    }
    const match = /^rgba?\(([^)]*)\)$/i.exec(value);
    if (!match) return null;
    const parts = match[1].split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3 || parts.length > 4) return null;
    const amount = (/** @type {string} */ part, /** @type {number} */ whole) => (part.endsWith('%') ? (parseFloat(part) / 100) * whole : Number(part));
    const values = parts.map((part, i) => amount(part, i === 3 ? 1 : 255));
    if (values.some(Number.isNaN)) return null;
    return [values[0], values[1], values[2], values[3] ?? 1];
}

/**
 * Whether two CSS colors are the same color. Hex, rgb() and rgba() compare by channel (to within rounding), with a
 * missing alpha as 1; other forms compare as strings.
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
export function sameColor(a, b) {
    const [x, y] = [channelsOf(a), channelsOf(b)];
    if (!x || !y) return a === b;
    return x.every((value, i) => Math.abs(value - y[i]) < (i === 3 ? 0.005 : 0.5));
}
