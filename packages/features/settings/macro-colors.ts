/** The setting `theme/macro_colors`: which color each name macro is marked with. */

export const MACRO_COLOR_SCHEMES = ['spread', 'analogous', 'complementary', 'split', 'triadic'] as const;

/** One macro's own hue, or its own color, which wins. */
export type MacroColor = { hue?: number; color?: string };

/** `seed`: the hue the scheme starts from, in degrees. `chroma`: as in OKLCH. `overrides`: by macro name. */
export type MacroColors = {
    scheme: (typeof MACRO_COLOR_SCHEMES)[number];
    seed: number;
    chroma: number;
    overrides: Record<string, MacroColor>;
};

export const DEFAULT_MACRO_COLORS: Readonly<MacroColors> = { scheme: 'spread', seed: 250, chroma: 0.14, overrides: {} };

/** The middles of the arcs each scheme takes hues from, in degrees from the seed, and how wide an arc is. */
const ARCS: Record<MacroColors['scheme'], { middles: readonly number[]; width: number }> = {
    spread: { middles: [180], width: 360 },
    analogous: { middles: [0], width: 120 },
    complementary: { middles: [0, 180], width: 60 },
    split: { middles: [0, 150, 210], width: 60 },
    triadic: { middles: [0, 120, 240], width: 60 },
};

/** Where in its scheme's arcs each name macro is, from 0 to 1: steps of the golden ratio, which keep them apart. */
const PLACES = Object.fromEntries(
    Object.entries({ user: 18, char: 19, group: 20 }).map(([name, step]) => [
        name,
        ((step * (Math.sqrt(5) - 1)) / 2) % 1,
    ]),
);

const turned = (hue: number) => ((hue % 360) + 360) % 360;

/** `value` as stored; what doesn't fit is the default. */
export function macroColorsOf(value: unknown): MacroColors {
    const given = (typeof value === 'object' && value !== null ? value : {}) as Partial<Record<string, unknown>>;
    const { scheme, seed, chroma, overrides } = given;
    const finite = (each: unknown, otherwise: number) => (Number.isFinite(each) ? (each as number) : otherwise);
    return {
        scheme: MACRO_COLOR_SCHEMES.find((each) => each === scheme) ?? DEFAULT_MACRO_COLORS.scheme,
        seed: finite(seed, DEFAULT_MACRO_COLORS.seed),
        chroma: finite(chroma, DEFAULT_MACRO_COLORS.chroma),
        overrides: typeof overrides === 'object' && overrides !== null ? { ...overrides } : {},
    };
}

/** The hue of each name macro, in degrees. */
export function macroHues({ scheme, seed, overrides }: MacroColors): Map<string, number> {
    const { middles, width } = ARCS[scheme];
    return new Map(
        Object.entries(PLACES).map(([name, place]) => {
            const own = overrides[name]?.hue;
            if (own !== undefined && Number.isFinite(own)) return [name, turned(own)];
            const along = place * middles.length;
            const arc = Math.floor(along);
            return [name, turned(seed + middles[arc]! + width * (along - arc - 0.5))];
        }),
    );
}

/** The stylesheet that colors what is marked `data-macro-name`; `isColor`: whether CSS takes a color. */
export function macroColorsCss(colors: MacroColors, isColor: (color: string) => boolean): string {
    const marked = (name: string, says: string) => `[data-macro-name=${JSON.stringify(name)} i] { ${says} }`;
    return [
        `:root { --macro-chroma: ${colors.chroma}; }`,
        ...[...macroHues(colors)].map(([name, hue]) => marked(name, `--macro-hue: ${hue};`)),
        ...Object.entries(colors.overrides).flatMap(([name, own]) =>
            typeof own?.color === 'string' && isColor(own.color) ? [marked(name, `--macro-color: ${own.color};`)] : [],
        ),
    ].join('\n');
}
