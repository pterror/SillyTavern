import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';

// The theme's base values, declared once. packages/kit/scripts/write-tokens-css.ts writes tokens.css from this list
// (test/tokens.test.ts checks it is current); the theme page's settings are to come from it too.

export type Syntax = '<color>' | '<length>' | '<number>';

export type Token = {
    readonly name: string;
    readonly syntax: Syntax;
    /** Computationally independent, as `@property` requires. */
    readonly initial: string;
    readonly label: Text;
    readonly group: 'colors' | 'shape' | 'type' | 'effects';
    /** [min, max, step], in `unit`s, for a length or a number the theme page offers as a range. */
    readonly range?: readonly [number, number, number];
    readonly unit?: Text;
    /** The old theme's value for it, until the old color settings are converted (a CSS expression). */
    readonly legacy?: string;
};

const token = (name: string, data: Omit<Token, 'name'>): Token => Object.freeze({ name, ...data });

export const SURFACE = token('surface', {
    syntax: '<color>',
    initial: 'rgb(23 23 23)',
    label: text`Panels`,
    group: 'colors',
    legacy: 'var(--SmartThemeBlurTintColor)',
});
export const RAISED = token('raised', {
    syntax: '<color>',
    initial: 'rgb(38 38 38)',
    label: text`Raised panels`,
    group: 'colors',
    legacy: 'var(--SmartThemeBlurTintColor)',
});
export const TEXT_COLOR = token('text', {
    syntax: '<color>',
    initial: 'rgb(220 220 210)',
    label: text`Text`,
    group: 'colors',
    legacy: 'var(--SmartThemeBodyColor)',
});
export const MUTED = token('muted', {
    syntax: '<color>',
    initial: 'rgb(145 145 145)',
    label: text`Secondary text`,
    group: 'colors',
    // The text color, fainter. The old theme has no color for this: its italics color is for emphasis in messages and
    // may be brighter than the text.
    legacy: 'color-mix(in oklab, var(--SmartThemeBodyColor) 65%, transparent)',
});
export const ACCENT = token('accent', {
    syntax: '<color>',
    initial: 'rgb(225 138 36)',
    label: text`Accent`,
    group: 'colors',
    legacy: 'var(--SmartThemeQuoteColor)',
});
export const DANGER = token('danger', {
    syntax: '<color>',
    initial: 'rgb(220 60 60)',
    label: text`Danger`,
    group: 'colors',
    legacy: 'var(--danger-color)',
});
export const WARNING = token('warning', {
    syntax: '<color>',
    initial: 'rgb(248 211 0)',
    label: text`Warning`,
    group: 'colors',
    legacy: 'var(--golden)',
});
export const SUCCESS = token('success', {
    syntax: '<color>',
    initial: 'rgb(88 182 0)',
    label: text`Success`,
    group: 'colors',
    legacy: 'var(--active)',
});
export const BORDER = token('border', {
    syntax: '<color>',
    initial: 'rgb(0 0 0 / 50%)',
    label: text`Borders`,
    group: 'colors',
    legacy: 'var(--SmartThemeBorderColor)',
});
export const FOCUS = token('focus', {
    syntax: '<color>',
    initial: 'rgb(100 160 255)',
    label: text`Focus ring`,
    group: 'colors',
    legacy: 'var(--SmartThemeBodyColor)',
});
export const SHADOW = token('shadow', {
    syntax: '<color>',
    initial: 'rgb(0 0 0 / 70%)',
    label: text`Popup shadows`,
    group: 'colors',
    legacy: 'var(--black70a)',
});
export const DIM = token('dim', {
    syntax: '<color>',
    initial: 'rgb(0 0 0 / 30%)',
    label: text`Page behind a dialog`,
    group: 'colors',
    legacy: 'var(--black30a)',
});
export const RADIUS = token('radius', {
    syntax: '<length>',
    initial: '6px',
    label: text`Corner roundness`,
    group: 'shape',
    range: [0, 16, 1],
    unit: text`px`,
});
export const FONT_SCALE = token('font-scale', {
    syntax: '<number>',
    initial: '1',
    label: text`Text size`,
    group: 'type',
    range: [0.5, 2, 0.05],
    legacy: 'var(--fontScale)',
});
export const SPACE = token('space', {
    syntax: '<length>',
    initial: '4px',
    label: text`Spacing`,
    group: 'shape',
    range: [2, 12, 1],
    unit: text`px`,
});
export const BLUR = token('blur', {
    syntax: '<length>',
    initial: '0px',
    label: text`Panel blur`,
    group: 'effects',
    range: [0, 30, 1],
    unit: text`px`,
});

export const TOKENS: readonly Token[] = [
    SURFACE,
    RAISED,
    TEXT_COLOR,
    MUTED,
    ACCENT,
    DANGER,
    WARNING,
    SUCCESS,
    BORDER,
    FOCUS,
    SHADOW,
    DIM,
    RADIUS,
    FONT_SCALE,
    SPACE,
    BLUR,
];

/** The custom property a token is. */
export const propertyOf = (token: Token): string => `--st-${token.name}`;

/** tokens.css: each token a typed custom property, and the old theme's values read while they exist. */
export function tokensCss(tokens: readonly Token[]): string {
    const properties = tokens.map(
        (each) =>
            `@property ${propertyOf(each)} {\n    syntax: '${each.syntax}';\n    inherits: true;\n    initial-value: ${each.initial};\n}\n`,
    );
    // An unset old variable makes the declaration invalid at computed-value time, so the token keeps its initial.
    const legacy = tokens.flatMap((each) =>
        each.legacy === undefined ? [] : [`        ${propertyOf(each)}: ${each.legacy};\n`],
    );
    return `/* Generated from tokens.ts by packages/kit/scripts/write-tokens-css.ts. */\n\n${properties.join('\n')}\n@layer kit-tokens {\n    :root {\n${legacy.join('')}    }\n}\n`;
}
