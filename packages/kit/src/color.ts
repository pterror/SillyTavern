// Colors as the color field edits them: OKLCH (lightness 0–1, chroma 0–0.4, hue in degrees, alpha 0–1), read from the
// CSS forms settings store (hex, rgb(), rgba(), oklch()). Source: CSS Color 4's OKLab conversion, sRGB D65.

export type Oklch = { readonly l: number; readonly c: number; readonly h: number; readonly alpha: number };

/** How a color was written, so an adjusted one is written the same way: settings store each in their own notation. */
export type Notation =
    | { readonly kind: 'hex' }
    | { readonly kind: 'rgb'; readonly name: 'rgb' | 'rgba'; readonly commas: boolean }
    | { readonly kind: 'oklch' };

export type Parsed = { readonly color: Oklch; readonly notation: Notation };

const NUMBER = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?`;
const FUNCTION = new RegExp(
    String.raw`^(rgba?|oklch)\(\s*(${NUMBER}%?)[\s,]+(${NUMBER}%?)[\s,]+(${NUMBER}(?:deg)?%?)(?:\s*[,/]\s*(${NUMBER}%?))?\s*\)$`,
    'i',
);

const amount = (part: string, whole: number) =>
    part.endsWith('%') ? (parseFloat(part) / 100) * whole : parseFloat(part);

const linear = (channel: number) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
const gamma = (channel: number) => (channel <= 0.0031308 ? 12.92 * channel : 1.055 * channel ** (1 / 2.4) - 0.055);

function rgbToOklch(r: number, g: number, b: number, alpha: number): Oklch {
    const [lr, lg, lb] = [linear(r), linear(g), linear(b)];
    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
    const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    const hue = (Math.atan2(B, A) * 180) / Math.PI;
    return { l: L, c: Math.hypot(A, B), h: hue < 0 ? hue + 360 : hue, alpha };
}

/** sRGB channels 0–1, clamped into the gamut. */
export function oklchToRgb(color: Oklch): readonly [number, number, number] {
    const radians = (color.h * Math.PI) / 180;
    const [A, B] = [color.c * Math.cos(radians), color.c * Math.sin(radians)];
    const l = (color.l + 0.3963377774 * A + 0.2158037573 * B) ** 3;
    const m = (color.l - 0.1055613458 * A - 0.0638541728 * B) ** 3;
    const s = (color.l - 0.0894841775 * A - 1.291485548 * B) ** 3;
    const channels = [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ] as const;
    const clamp = (channel: number) => Math.min(1, Math.max(0, gamma(channel)));
    return [clamp(channels[0]), clamp(channels[1]), clamp(channels[2])];
}

/** A stored color as OKLCH, and its notation; null for a form the field can't take apart (a name, `var()`). */
export function parseColor(css: string): Parsed | null {
    const value = css.trim();
    const hex = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(value)?.[1];
    if (hex !== undefined) {
        const digits = hex.length <= 4 ? hex.split('').map((digit) => digit + digit) : (hex.match(/../g) ?? []);
        const [r = 0, g = 0, b = 0, a = 255] = digits.map((pair) => parseInt(pair, 16));
        return { color: rgbToOklch(r / 255, g / 255, b / 255, a / 255), notation: { kind: 'hex' } };
    }
    const match = FUNCTION.exec(value);
    if (match === null) return null;
    const [, kind = '', x = '', y = '', z = '', a] = match;
    const alpha = a === undefined ? 1 : amount(a, 1);
    const name = kind.toLowerCase();
    if (name === 'oklch') {
        return { color: { l: amount(x, 1), c: amount(y, 0.4), h: parseFloat(z), alpha }, notation: { kind: 'oklch' } };
    }
    return {
        color: rgbToOklch(amount(x, 255) / 255, amount(y, 255) / 255, amount(z, 255) / 255, alpha),
        notation: { kind: 'rgb', name: name === 'rgba' ? 'rgba' : 'rgb', commas: value.includes(',') },
    };
}

const round = (value: number, digits: number) => Number(value.toFixed(digits));

const byte = (channel: number) => Math.round(channel * 255);

/** `color` written in `notation`; hex and rgb() are sRGB, so a color outside it is clamped into it. */
export function formatColor(color: Oklch, notation: Notation): string {
    const opaque = color.alpha >= 1;
    switch (notation.kind) {
        case 'oklch':
            return `oklch(${round(color.l, 3)} ${round(color.c, 3)} ${round(color.h, 1)}${opaque ? '' : ` / ${round(color.alpha, 2)}`})`;
        case 'hex': {
            const bytes = [...oklchToRgb(color).map(byte), ...(opaque ? [] : [byte(color.alpha)])];
            return `#${bytes.map((part) => part.toString(16).padStart(2, '0')).join('')}`;
        }
        case 'rgb': {
            const channels = oklchToRgb(color).map(byte);
            // rgba() always names its alpha; rgb() names it only when it isn't opaque.
            const alpha = notation.name === 'rgba' || !opaque ? round(color.alpha, 2) : null;
            if (notation.commas) {
                return `${notation.name}(${[...channels, ...(alpha === null ? [] : [alpha])].join(', ')})`;
            }
            return `${notation.name}(${channels.join(' ')}${alpha === null ? '' : ` / ${alpha}`})`;
        }
    }
}
