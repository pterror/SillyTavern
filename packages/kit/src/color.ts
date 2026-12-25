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

type Triple = readonly [number, number, number];
type Matrix = readonly [Triple, Triple, Triple];

const times = (matrix: Matrix, [x, y, z]: Triple): Triple => {
    const row = ([a, b, c]: Triple) => a * x + b * y + c * z;
    return [row(matrix[0]), row(matrix[1]), row(matrix[2])];
};

// Source of the matrices and curves below: CSS Color 4's sample code (conversions.js).
const D50_TO_D65: Matrix = [
    [0.955473421488075, -0.02309845494876471, 0.06325924320057072],
    [-0.0283697093338637, 1.0099953980813041, 0.021041441191917323],
    [0.012314014864481998, -0.020507649298898964, 1.330365926242124],
];
const SRGB: Matrix = [
    [506752 / 1228815, 87881 / 245763, 12673 / 70218],
    [87098 / 409605, 175762 / 245763, 12673 / 175545],
    [7918 / 409605, 87881 / 737289, 1001167 / 1053270],
];
const P3: Matrix = [
    [608311 / 1250200, 189793 / 714400, 198249 / 1000160],
    [35783 / 156275, 247089 / 357200, 198249 / 2500400],
    [0, 32229 / 714400, 5220557 / 5000800],
];
const A98: Matrix = [
    [573536 / 994567, 263643 / 1420810, 187206 / 994567],
    [591459 / 1989134, 6239551 / 9945670, 374412 / 4972835],
    [53769 / 1989134, 351524 / 4972835, 4929758 / 4972835],
];
const REC2020: Matrix = [
    [63426534 / 99577255, 20160776 / 139408157, 47086771 / 278816314],
    [26158966 / 99577255, 472592308 / 697040785, 8267143 / 139408157],
    [0, 19567812 / 697040785, 295819943 / 278816314],
];
const PROPHOTO: Matrix = [
    [0.7977666449006423, 0.13518129740053308, 0.0313477341283922],
    [0.2880748288194013, 0.711835234241873, 0.00008993693872564],
    [0, 0, 0.8251046025104602],
];
const XYZ: Matrix = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
];

type Curve = (channel: number) => number;
type Space = { readonly curve: Curve; readonly xyz: Matrix; readonly d50?: true };

const same: Curve = (channel) => channel;

/** color()'s spaces: a channel's curve to linear light, and from there to XYZ, relative to D65 or, with `d50`, D50. */
const SPACES: Readonly<Record<string, Space>> = {
    srgb: { curve: linear, xyz: SRGB },
    'srgb-linear': { curve: same, xyz: SRGB },
    'display-p3': { curve: linear, xyz: P3 },
    'display-p3-linear': { curve: same, xyz: P3 },
    'a98-rgb': { curve: (channel) => channel ** (563 / 256), xyz: A98 },
    'prophoto-rgb': {
        curve: (channel) => (channel <= 16 / 512 ? channel / 16 : channel ** 1.8),
        xyz: PROPHOTO,
        d50: true,
    },
    // BT.2020's own curve, which Chromium draws with; CSS Color 4 has since moved to a plain 2.4 power.
    rec2020: {
        curve: (channel) => (channel < 0.08124 ? channel / 4.5 : ((channel + 0.0992968) / 1.0992968) ** (1 / 0.45)),
        xyz: REC2020,
    },
    xyz: { curve: same, xyz: XYZ },
    'xyz-d65': { curve: same, xyz: XYZ },
    'xyz-d50': { curve: same, xyz: XYZ, d50: true },
};

/** OKLab's lightness of an XYZ color relative to D65. */
function xyzLightness([x, y, z]: Triple): number {
    const l = Math.cbrt(0.819022437996703 * x + 0.3619062600528904 * y - 0.1288737815209879 * z);
    const m = Math.cbrt(0.0329836539323885 * x + 0.9292868615863434 * y + 0.0361446663506424 * z);
    const s = Math.cbrt(0.0481771893596242 * x + 0.2642395317527308 * y + 0.6335478284694309 * z);
    return 0.210454268309314 * l + 0.7936177747023054 * m - 0.0040720430116193 * s;
}

function labLightness(lightness: number, a: number, b: number): number {
    const y = (lightness + 16) / 116;
    const cube = (f: number) => (f ** 3 > 216 / 24389 ? f ** 3 : ((116 * f - 16) * 27) / 24389);
    const d50: Triple = [
        (cube(y + a / 500) * 0.3457) / 0.3585,
        cube(y),
        (cube(y - b / 200) * (1 - 0.3457 - 0.3585)) / 0.3585,
    ];
    return xyzLightness(times(D50_TO_D65, d50));
}

const WIDE = new RegExp(
    String.raw`^(?:(lab|lch|oklab)\(|color\(\s*([a-z\d-]+)\s)\s*(${NUMBER}%?)\s+(${NUMBER}%?)\s+(${NUMBER}(?:deg)?%?)(?:\s*/\s*(${NUMBER}%?))?\s*\)$`,
    'i',
);

/**
 * The OKLab lightness (0–1) and alpha of a color in any form a computed one has: those `parseColor` reads, lab(),
 * lch(), oklab() and color(), with `none` for any part. Browsers compute every other form (names, hsl(), hwb(),
 * color-mix(), relative colors) to one of these. Null for anything else, a color space not in `SPACES` included.
 */
export function lightnessOf(css: string): { readonly l: number; readonly alpha: number } | null {
    const value = css.trim().replace(/\bnone\b/gi, '0');
    const parsed = parseColor(value);
    if (parsed !== null) return { l: parsed.color.l, alpha: parsed.color.alpha };
    const match = WIDE.exec(value);
    if (match === null) return null;
    const [, kind = 'color', space = '', x = '', y = '', z = '', a] = match;
    const alpha = a === undefined ? 1 : amount(a, 1);
    switch (kind.toLowerCase()) {
        case 'oklab':
            return { l: amount(x, 1), alpha };
        case 'lab':
            return { l: labLightness(amount(x, 100), amount(y, 125), amount(z, 125)), alpha };
        case 'lch': {
            const [chroma, hue] = [amount(y, 150), (parseFloat(z) * Math.PI) / 180];
            return { l: labLightness(amount(x, 100), chroma * Math.cos(hue), chroma * Math.sin(hue)), alpha };
        }
    }
    const named = space.toLowerCase();
    const from = Object.hasOwn(SPACES, named) ? SPACES[named] : undefined;
    if (from === undefined) return null;
    // Channels may be outside 0–1; the curve is mirrored for negative ones.
    const toLinear = (part: string) => {
        const channel = amount(part, 1);
        return Math.sign(channel) * from.curve(Math.abs(channel));
    };
    const xyz = times(from.xyz, [toLinear(x), toLinear(y), toLinear(z)]);
    return { l: xyzLightness(from.d50 === true ? times(D50_TO_D65, xyz) : xyz), alpha };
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
