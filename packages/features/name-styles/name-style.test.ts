import { expect, test } from 'vite-plus/test';
import { HAS_LOOK, nameStyleCss, nameStylePlacementCss, markCss, markVisible } from '@st/protocol/name-styles';
import {
    MAX_USES,
    declarationsOfCss,
    isRejection,
    resolveLevels,
    resolveMark,
    sanitizeDeclaration,
    storedNameStyle,
    storedMark,
} from './name-style.ts';
import type { StoredNameStyle } from './name-style.ts';

const HASH = 'a'.repeat(64);
const FONT = `${HASH}.woff2`;
const ok = (property: string, value: string, fonts: ReadonlySet<string> | 'any' = new Set()) => {
    const d = sanitizeDeclaration(property, value, fonts);
    if (isRejection(d)) throw new Error(`${property}: ${value} refused: ${d.why}`);
    return d;
};
const rejected = (property: string, value: string, fonts: ReadonlySet<string> | 'any' = new Set()) =>
    isRejection(sanitizeDeclaration(property, value, fonts));

test('keeps colors, gradients and background-clipped text as written', () => {
    expect(ok('color', 'rgb(200 10 10 / 50%)')).toEqual({ property: 'color', value: 'rgb(200 10 10 / 50%)' });
    expect(ok('Color', '  #c0ffee ')).toEqual({ property: 'color', value: '#c0ffee' });
    expect(ok('color', 'var(--SmartThemeQuoteColor)').value).toBe('var(--SmartThemeQuoteColor)');
    expect(ok('background-image', 'linear-gradient(90deg, gold, oklch(70% 0.1 200))').property).toBe(
        'background-image',
    );
    expect(ok('background-image', 'url("https://example.com/a.png")').value).toBe('url("https://example.com/a.png")');
    expect(rejected('background-image', 'url(data:image/png;base64,AAAA)')).toBe(true);
    expect(ok('background-image', 'url("data:image/png;base64,AAAA")')).toBeTruthy();
    expect(ok('background-clip', 'text').value).toBe('text');
    expect(ok('-webkit-text-fill-color', 'transparent').value).toBe('transparent');
    expect(rejected('color', '#abcde')).toBe(true);
    expect(rejected('background-clip', 'margin-box')).toBe(true);
});

test('keeps only effects that render on the span itself', () => {
    expect(ok('text-shadow', '0 0 4px gold, 1px 1px 0 rgba(0, 0, 0, 0.5)')).toBeTruthy();
    expect(ok('filter', 'drop-shadow(0 0 2px red) blur(0.5px)')).toBeTruthy();
    expect(ok('filter', 'none')).toBeTruthy();
    expect(rejected('filter', 'grayscale(1)')).toBe(true);
    expect(rejected('filter', 'url(#f)')).toBe(true);
    expect(ok('-webkit-text-stroke', '1px black')).toBeTruthy();
    expect(ok('paint-order', 'stroke fill')).toBeTruthy();
    expect(ok('text-decoration-line', 'underline')).toBeTruthy();
    for (const style of ['solid', 'double', 'wavy']) expect(ok('text-decoration-style', style)).toBeTruthy();
    expect(rejected('text-decoration-style', 'dotted')).toBe(true);
    expect(rejected('text-decoration-style', 'dashed')).toBe(true);
    expect(rejected('text-decoration', 'underline dotted')).toBe(true);
    expect(ok('text-decoration-thickness', '2px')).toBeTruthy();
});

test('keeps letter spacing within bounds, weight, italic and small caps', () => {
    expect(ok('letter-spacing', '0.1em')).toBeTruthy();
    expect(ok('word-spacing', '4px')).toBeTruthy();
    expect(rejected('letter-spacing', '3em')).toBe(true);
    expect(rejected('letter-spacing', '500px')).toBe(true);
    expect(rejected('letter-spacing', '10vw')).toBe(true);
    expect(ok('font-weight', '650')).toBeTruthy();
    expect(ok('font-weight', 'bold')).toBeTruthy();
    expect(rejected('font-weight', '2000')).toBe(true);
    expect(ok('font-style', 'italic')).toBeTruthy();
    expect(ok('font-variant-caps', 'small-caps')).toBeTruthy();
    expect(ok('opacity', '0.6')).toBeTruthy();
    expect(rejected('opacity', '2')).toBe(true);
});

test("accepts only the app's fonts or the world's", () => {
    expect(ok('font-family', 'noto-sans, serif')).toEqual({ property: 'font-family', value: 'noto-sans, serif' });
    expect(ok('font-family', `"${FONT}", sans-serif`, new Set([FONT]))).toBeTruthy();
    expect(rejected('font-family', `"${FONT}"`)).toBe(true);
    expect(ok('font-family', `"${FONT}"`, 'any')).toBeTruthy();
    expect(rejected('font-family', 'Comic Sans MS')).toBe(true);
    expect(rejected('font-family', 'noto-sans, noto-sans-mono')).toBe(true);
    expect(rejected('font-family', `${FONT}`, 'any')).toBe(true);
});

test("accepts only the app's animations", () => {
    expect(ok('animation-name', 'shimmer')).toBeTruthy();
    expect(ok('animation-duration', '2s')).toBeTruthy();
    expect(ok('animation-timing-function', 'cubic-bezier(0.2, 0, 0.2, 1)')).toBeTruthy();
    expect(ok('animation-iteration-count', 'infinite')).toBeTruthy();
    expect(rejected('animation-name', 'spin')).toBe(true);
    expect(rejected('animation', 'shimmer 2s')).toBe(true);
});

test('drops properties that move, size or escape the span', () => {
    for (const [property, value] of [
        ['position', 'absolute'],
        ['margin', '0'],
        ['padding', '4px'],
        ['display', 'block'],
        ['width', '10px'],
        ['height', '10px'],
        ['font-size', '40px'],
        ['line-height', '3'],
        ['transform', 'scale(2)'],
        ['content', '"x"'],
        ['--x', 'red'],
        ['background', 'red'],
        ['top', '0'],
        ['z-index', '9'],
    ])
        expect(rejected(property as string, value as string), property).toBe(true);
});

test('rejects hostile values', () => {
    expect(rejected('color', 'red /* */')).toBe(true);
    expect(rejected('color', 'red; position: fixed')).toBe(true);
    expect(rejected('color', 'red} body { display: none')).toBe(true);
    expect(rejected('color', 'red !important')).toBe(true);
    expect(rejected('color', '\\72 ed')).toBe(true);
    expect(rejected('color', 'expression(alert(1))')).toBe(true);
    expect(rejected('color', 'red‮')).toBe(true);
    expect(rejected('color', '@import url(x)')).toBe(true);
    expect(rejected('color', 'attr(title)')).toBe(true);
    expect(rejected('background-image', 'url(javascript:alert(1))')).toBe(true);
    expect(rejected('background-image', 'url("javascript:alert(1)")')).toBe(true);
    expect(rejected('background-image', 'url(a) b) ;')).toBe(true);
    expect(rejected('background-image', 'url("a" ) )')).toBe(true);
    expect(rejected('background-image', 'url(a b)')).toBe(true);
    expect(rejected('background-image', 'url("x\\"); }")')).toBe(true);
    expect(rejected('background-image', "url('x'\")")).toBe(true);
    expect(rejected('background-image', 'image-set("a.png" 1x)')).toBe(true);
    expect(rejected('background-image', 'url(data:text/html,x)')).toBe(true);
    expect(rejected('col\\6fr', 'red')).toBe(true);
    expect(rejected('cоlor', 'red')).toBe(true);
    expect(rejected('color', 'rgb(1, 2, 3')).toBe(true);
    expect(rejected('color', 'red)')).toBe(true);
    expect(rejected('color', '"red"')).toBe(true);
    expect(rejected('color', '')).toBe(true);
});

test('parses CSS text as declarations only', () => {
    expect(declarationsOfCss('color: red; /* glow */ text-shadow: 0 0 2px gold')).toEqual([
        { property: 'color', value: 'red' },
        { property: 'text-shadow', value: '0 0 2px gold' },
    ]);
    expect(declarationsOfCss('color: red } body { color: blue')).toHaveProperty('rejected');
    expect(declarationsOfCss('@import url(x); color: red')).toHaveProperty('rejected');
    expect(declarationsOfCss('@media print { color: red }')).toHaveProperty('rejected');
    expect(declarationsOfCss('')).toEqual([]);
});

test('keeps the valid parts of a stored style and reports rejections', () => {
    const { nameStyle, rejected: out } = storedNameStyle(
        {
            rest: [
                { property: 'color', value: 'red' },
                { property: 'position', value: 'fixed' },
                { property: 'color', value: 'blue' },
            ],
            selected: [{ property: 'font-weight', value: 'bold' }],
            picture: { before: true, sideways: 3 },
            note: 'the heir',
            uses: ['00000000-0000-4000-8000-000000000001', 'not an id', '00000000-0000-4000-8000-000000000001'],
        },
        new Set(),
    );
    expect(nameStyle).toEqual({
        rest: [{ property: 'color', value: 'blue' }],
        selected: [{ property: 'font-weight', value: 'bold' }],
        picture: { before: true },
        note: 'the heir',
        uses: ['00000000-0000-4000-8000-000000000001'],
    });
    expect(out).toEqual([{ property: 'position', value: 'fixed', why: 'This property can’t be set.' }]);
    expect(storedNameStyle('red', new Set()).nameStyle).toBeNull();
    expect(storedNameStyle({ rest: 'color: red' }, new Set()).nameStyle).toBeNull();
    const many = Array.from({ length: MAX_USES + 2 }, (_, i) => `00000000-0000-4000-8000-00000000000${i}`);
    expect(storedNameStyle({ uses: many }, new Set()).nameStyle?.uses).toHaveLength(MAX_USES);
});

test('resolves levels from theme to thing per layer and property', () => {
    const theme: StoredNameStyle = { rest: [{ property: 'color', value: 'gray' }], picture: { before: true } };
    const world: StoredNameStyle = {
        rest: [
            { property: 'color', value: 'teal' },
            { property: 'font-style', value: 'italic' },
        ],
    };
    const shared: StoredNameStyle = {
        wordHover: [{ property: 'text-shadow', value: '0 0 4px gold' }],
        note: 'house',
    };
    const thing: StoredNameStyle = {
        rest: [{ property: 'font-family', value: `"${FONT}"` }],
        picture: { before: false, after: true },
        note: '',
    };
    const resolved = resolveLevels([theme, world, shared, thing]);
    expect(resolved.layers).toEqual({
        rest: [
            { property: 'color', value: 'teal' },
            { property: 'font-style', value: 'italic' },
            { property: 'font-family', value: `"name-style-font-${HASH.slice(0, 16)}"` },
        ],
        wordHover: [{ property: 'text-shadow', value: '0 0 4px gold' }],
    });
    expect(resolved.picture).toEqual({ before: false, after: true, crop: null, image: null });
    expect(resolved.note).toBeNull();
    expect(resolved.fonts).toEqual([
        { family: `name-style-font-${HASH.slice(0, 16)}`, url: `/fonts/${FONT}`, format: 'woff2' },
    ]);
    expect(resolveLevels([world, theme]).layers.rest?.[0]).toEqual({ property: 'font-style', value: 'italic' });
    expect(resolveLevels([{ rest: [{ property: 'font-family', value: 'noto-sans' }] }]).layers.rest).toEqual([
        { property: 'font-family', value: '"Noto Sans"' },
    ]);
    expect(resolveLevels([{ rest: [{ property: 'animation-name', value: 'shimmer' }] }]).layers.rest).toEqual([
        { property: 'animation-name', value: 'name-style-shimmer' },
    ]);
});

test('orders state rules above rest at single-class specificity', () => {
    const css = nameStyleCss('42', {
        layers: {
            rest: [{ property: 'color', value: 'teal' }],
            messageHover: [{ property: 'color', value: 'gold' }],
            wordHover: [{ property: 'text-shadow', value: '0 0 2px gold' }],
            selected: [{ property: 'color', value: 'white' }],
        },
        picture: { before: false, after: false, crop: null, image: null },
        note: null,
        fonts: [],
    });
    expect(css.split('\n')).toEqual([
        `.name-style-42${HAS_LOOK} { color: teal; }`,
        `:where(.name-style-scope:hover, .name-style-scope:focus-within, .name-style-force-message-hover) .name-style-42${HAS_LOOK} { color: gold; }`,
        `.name-style-42${HAS_LOOK}:where(:hover, :focus-visible, .name-style-force-word-hover *) { text-shadow: 0 0 2px gold; }`,
        `.name-style-42${HAS_LOOK}:where([data-selected]) { color: white; }`,
    ]);
});

test('keeps a well-formed small picture crop or image', () => {
    const image = `${'ab'.repeat(32)}.png`;
    const kept = storedNameStyle(
        { picture: { before: true, crop: { x: 0.25, y: 0.1, width: 0.5, height: 0.4 }, image: '../secret.png' } },
        'any',
    );
    expect(kept.nameStyle?.picture).toEqual({ before: true, crop: { x: 0.25, y: 0.1, width: 0.5, height: 0.4 } });
    for (const crop of [
        { x: 0.8, y: 0, width: 0.5, height: 0.5 },
        { x: 0, y: 0, width: 0.01, height: 0.5 },
        { x: -0.1, y: 0, width: 0.5, height: 0.5 },
        { x: 0, y: 0, width: '1', height: 1 },
    ])
        expect(storedNameStyle({ picture: { crop } }, 'any').nameStyle).toEqual({});
    const resolved = resolveLevels([
        { picture: { before: true, crop: { x: 0, y: 0, width: 1, height: 1 } } },
        { picture: { image, crop: { x: 0.5, y: 0.5, width: 0.5, height: 0.5 } } },
    ]);
    expect(resolved.picture).toEqual({
        before: true,
        after: false,
        crop: { x: 0.5, y: 0.5, width: 0.5, height: 0.5 },
        image: `/stored-images/${image}`,
    });
    const box = `.name-style-box-7${HAS_LOOK}`;
    expect(nameStylePlacementCss('7', resolved).split('\n')).toEqual([
        `${box} > .name-picture-before { display: inline-block; }`,
        `${box}.name-inline::before { display: inline-block; }`,
        `${box} > .name-picture, ${box}.name-inline::before, ${box}.name-inline > .named::after { background-image: url("/stored-images/${image}"); background-size: 200% 200%; background-position: 100% 100%; }`,
    ]);
});

test('renders the trigger mark dotted at rest with states layered on top', () => {
    expect(resolveMark({})).toEqual({
        rest: { style: 'dotted', color: 'currentColor', opacity: 1 },
        earlierReply: { style: 'dotted', color: 'currentColor', opacity: 1 },
        messageHover: { style: 'dotted', color: 'currentColor', opacity: 1 },
        wordHover: { style: 'dotted', color: 'currentColor', opacity: 1 },
    });
    const pointing = resolveMark({ rest: { style: 'none' }, messageHover: { style: 'dotted', opacity: 0.5 } });
    expect(pointing.rest).toEqual({ style: 'none', color: 'currentColor', opacity: 1 });
    expect(pointing.messageHover).toEqual({ style: 'dotted', color: 'currentColor', opacity: 0.5 });
    expect(pointing.wordHover).toEqual(pointing.messageHover);
    const word = resolveMark({ rest: { style: 'dashed', color: '#ff0000' }, wordHover: { style: 'large-dots' } });
    expect(word.messageHover).toEqual({ style: 'dashed', color: '#ff0000', opacity: 1 });
    expect(word.wordHover).toEqual({ style: 'large-dots', color: '#ff0000', opacity: 1 });
    expect(word.earlierReply).toEqual(word.rest);
    const earlier = resolveMark({ rest: { color: '#ff0000' }, earlierReply: { style: 'dashed', opacity: 0.5 } });
    expect(earlier.earlierReply).toEqual({ style: 'dashed', color: '#ff0000', opacity: 0.5 });
    expect(earlier.messageHover).toEqual(earlier.rest);
});

test('keeps only mark settings in a stored mark', () => {
    expect(
        storedMark({
            rest: { style: 'dashed', color: ' #00ff00 ', opacity: 0.4, width: 9 },
            messageHover: { style: 'wavy', color: 'red; position: fixed', opacity: 2 },
            selected: { style: 'none' },
        }),
    ).toEqual({ rest: { style: 'dashed', color: '#00ff00', opacity: 0.4 } });
    expect(storedMark('dotted')).toEqual({});
});

test('emits mark rules at zero specificity in state order', () => {
    const css = markCss(resolveMark({ rest: { style: 'none' }, messageHover: { style: 'dashed', opacity: 0.5 } }));
    const [rest, earlier, message, word] = css.split('\n');
    expect(rest).toBe(':where(.trigger-mark) { text-decoration-line: none; }');
    expect(earlier).toBe(':where(.trigger-mark.trigger-mark-earlier) { text-decoration-line: none; }');
    expect(message).toMatch(
        /^:where\(\.name-style-scope:hover, \.name-style-scope:focus-within, \.name-style-force-message-hover\) :where\(\.trigger-mark\) \{/,
    );
    expect(message).toContain('text-decoration-style: dashed;');
    expect(message).toContain('text-decoration-color: color-mix(in srgb, currentColor 50%, transparent);');
    expect(word).toMatch(
        /^:where\(\.trigger-mark:hover, \.trigger-mark:focus-visible, \.name-style-force-word-hover \.trigger-mark\)/,
    );
    const large = markCss(resolveMark({ rest: { style: 'large-dots' } }));
    expect(large).toContain(
        'text-decoration-style: dotted; text-decoration-color: currentColor; text-decoration-thickness: 0.2em;',
    );
});

test('skips a mark that no state renders', () => {
    expect(markVisible(resolveMark({}))).toBe(true);
    expect(markVisible(resolveMark({ rest: { style: 'none' }, messageHover: { style: 'dotted' } }))).toBe(true);
    expect(markVisible(resolveMark({ rest: { style: 'none' } }))).toBe(false);
});
