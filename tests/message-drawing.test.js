import { beforeAll, expect, mock, test } from 'bun:test';
import { Window } from 'happy-dom';

const window = new Window({ url: 'http://localhost:8000/' });
globalThis.window = /** @type {any} */ (window);
globalThis.document = /** @type {any} */ (window.document);
globalThis.location = /** @type {any} */ (window.location);
globalThis.Element = /** @type {any} */ (window.Element);

mock.module('../public/lib.js', async () => {
    const { default: createDOMPurify } = await import('dompurify');
    const { default: css } = await import('@adobe/css-tools');
    const { default: hljs } = await import('highlight.js');
    const { viewer } = await import('@pterror/interact-text/viewer');
    const { GFM, parser: markdownParser } = await import('@lezer/markdown');
    const { parseMixed } = await import('@lezer/common');
    const { parser: htmlParser } = await import('@lezer/html');
    const { definitionOf, gfmRules, htmlRules, markdownRules } = await import('@pterror/interact-markdown/rules');
    return {
        DOMPurify: createDOMPurify(/** @type {any} */ (window)), css, hljs, viewer,
        markdownParser, GFM, htmlParser, parseMixed, markdownRules, gfmRules, htmlRules, definitionOf,
    };
});

/** @type {ReturnType<typeof import('../public/scripts/chat-text/message-drawing.js').messageDrawing>} */
let drawing;
let fades = true;
const showing = { mediaAllowed: (/** @type {readonly string[]} */ present) => !present.includes('private.png'), autoplay: () => false, fadesIn: () => fades };

beforeAll(async () => {
    const { messageDrawing } = await import('../public/scripts/chat-text/message-drawing.js');
    drawing = messageDrawing({
        settings: () => ({}),
        substituteNames: text => text,
        failed: error => { throw error; },
        t: (strings, ...values) => String.raw({ raw: strings }, ...values),
    });
});

/**
 * @param {string} text
 * @param {Partial<import('@st/chats/protocol').MessageVoice>} [voice]
 */
function drawn(text, voice = {}) {
    const host = document.createElement('div');
    document.body.append(host);
    drawing.reader(host, { chat: 'tab', present: [], part: 'text', generated: [], macros: null, ...voice }, showing).show(text, []);
    return host;
}

const macros = (/** @type {string} */ name) => ({ values: { '{{user}}': name } });

test('two chats drawn at once each show their own names', () => {
    const one = drawn('Hello, {{user}}.', { chat: 'one', macros: macros('Ann') });
    const other = drawn('Hello, {{user}}.', { chat: 'other', macros: macros('Bea') });
    expect(one.textContent).toBe('Hello, Ann.');
    expect(other.textContent).toBe('Hello, Bea.');
});

test('a macro in what a model wrote stays as written', () => {
    expect(drawn('Hello, {{user}}.', { macros: macros('Ann'), generated: [[0, null]] }).textContent).toBe('Hello, {{user}}.');
});

test('media from other sites load unless someone present forbids it', () => {
    const image = '<img src="https://elsewhere.example/a.png">';
    expect(drawn(image, { present: ['open.png'] }).querySelector('img')?.getAttribute('src')).toBe('https://elsewhere.example/a.png');
    const asking = drawn(image, { present: ['open.png', 'private.png'] });
    expect(asking.querySelector('[src]')).toBeNull();
    expect(asking.querySelector('[aria-label="Show what is at elsewhere.example"]')).not.toBeNull();
});

test('a card\'s styles are for the whole app, its classes and media held to the rules of chat text', () => {
    const notes = 'A **note**.\n\n<style>\nbody { color: red; }\n.box { background: url(https://elsewhere.example/a.png); }\n</style>';
    const css = drawing.cardStyles(notes, true);
    expect(css).toContain('body {\n  color: red;');
    expect(css).toContain('.custom-box');
    expect(css).toContain('elsewhere.example');
    expect(drawing.cardStyles(notes, false)).not.toContain('elsewhere.example');
    expect(drawing.cardStyles('No styles.', true)).toBe('');
});

test('what is added to a reply being written fades in, if the user wants that', () => {
    const fading = (/** @type {Partial<import('@st/chats/protocol').MessageVoice>} */ voice) => {
        const host = document.createElement('div');
        document.body.append(host);
        const reader = drawing.reader(host, { chat: 'tab', present: [], part: 'text', generated: [], macros: null, ...voice }, showing);
        reader.show('It rains', []);
        const atFirst = host.querySelectorAll('.text-fade-in').length;
        reader.show('It rains again', []);
        return [atFirst, [...host.querySelectorAll('.text-fade-in')].map(each => each.textContent).join('')];
    };
    expect(fading({ streamed: true })).toEqual([0, ' again']);
    expect(fading({})).toEqual([0, '']);
    fades = false;
    expect(fading({ streamed: true })).toEqual([0, '']);
    fades = true;
});
