import { describe, test, expect, jest, beforeAll } from '@jest/globals';
import { Window } from 'happy-dom';

const window = new Window({ url: 'http://localhost:8000/' });
globalThis.window = /** @type {any} */ (window);
globalThis.document = /** @type {any} */ (window.document);
globalThis.location = /** @type {any} */ (window.location);
globalThis.Element = /** @type {any} */ (window.Element);

jest.unstable_mockModule('../public/lib.js', async () => {
    const { default: createDOMPurify } = await import('dompurify');
    const { default: css } = await import('@adobe/css-tools');
    const { default: hljs } = await import('highlight.js');
    const { reader } = await import('@pterror/interact-editor/reader');
    const { GFM, parser: markdownParser } = await import('@lezer/markdown');
    const { parseMixed } = await import('@lezer/common');
    const { parser: htmlParser } = await import('@lezer/html');
    const { definitionOf, gfmLook, htmlLook, markdownLook } = await import('@pterror/interact-markdown/look');
    return {
        DOMPurify: createDOMPurify(/** @type {any} */ (window)), css, hljs, reader,
        markdownParser, GFM, htmlParser, parseMixed, markdownLook, gfmLook, htmlLook, definitionOf,
    };
});
/** @type {import('../public/scripts/macro-pill.js').Translate} */
const translate = (strings, ...values) => String.raw({ raw: strings }, ...values);

/** @type {typeof import('../public/scripts/chat-text/surface.js')} */
let surface;
/** @type {typeof import('../public/scripts/chat-text/policy.js')} */
let policy;
/** @type {typeof import('../public/scripts/chat-text/macros.js')} */
let macros;
/** @type {typeof import('../public/scripts/chat-text/lore-marks.js')} */
let lore;
/** @type {typeof import('../public/scripts/hash-utils.js')} */
let hashes;
/** @type {typeof import('../public/scripts/text-authorship.js')} */
let textAuthorship;

beforeAll(async () => {
    surface = await import('../public/scripts/chat-text/surface.js');
    policy = await import('../public/scripts/chat-text/policy.js');
    macros = await import('../public/scripts/chat-text/macros.js');
    lore = await import('../public/scripts/chat-text/lore-marks.js');
    hashes = await import('../public/scripts/hash-utils.js');
    textAuthorship = await import('../public/scripts/text-authorship.js');
});

/**
 * @param {readonly import('@pterror/interact-editor/reader').Range[]} ranges
 * @returns {import('@pterror/interact-editor/reader').Overlay}
 */
const overlayOf = ranges => ({ ranges: () => ranges, watch: () => () => undefined });

/**
 * @param {{ mediaAllowed?: boolean, autoplay?: boolean, values?: Record<string, string | null>, grammar?: object, authorship?: import('../public/scripts/text-authorship.js').MacroAuthorship | null }} [options]
 * @returns {import('../public/scripts/chat-text/surface.js').TextSetup}
 */
function setup({ mediaAllowed = true, autoplay = false, values = {}, grammar = {}, authorship = null } = {}) {
    return {
        key: JSON.stringify([mediaAllowed, autoplay, values, grammar, authorship]),
        grammar: { dialogueQuotes: true, ...grammar },
        html: policy.chatHtmlPolicy({ mediaAllowed: () => mediaAllowed, autoplay: () => autoplay, styleScope: '.mes_text ' }),
        macro: macros.macroValuePieces({ get: source => values[source], about: () => undefined }, () => null, translate, textAuthorship.authorshipLookup(authorship)),
        macroValue: source => values[source],
        authorship,
    };
}

/**
 * @param {string} text
 * @param {Parameters<typeof setup>[0]} [options]
 * @returns {string} what the reader draws for the text
 */
function renderHtml(text, options) {
    return surface.renderedText(text, setup(options)).innerHTML;
}

describe('chat text rendering', () => {
    test('fades only appended streamed text and keeps ordinary text unfaded', () => {
        const host = document.createElement('div');
        document.body.append(host);
        try {
            surface.showText(host, 'Already read. ', setup());
            expect(host.querySelector('.text-fade-in')).toBeNull();
            surface.showText(host, 'Already read. New text.', setup(), { fade: true });
            expect(host.querySelector('.text-fade-in')?.textContent).toBe('New text.');
            expect(host.textContent).toBe('Already read. New text.');
        } finally {
            surface.stopText(host);
            host.remove();
        }
    });

    test.each([
        '```text\n**literal** {{user}}\n```',
        '~~~text\n**literal** {{user}}\n~~~',
        '    **literal** {{user}}',
        '`**literal** {{user}}`',
        '``**literal** {{user}}``',
    ])('renders macros inside code with the shared grammar (%s)', source => {
        for (const encodeTags of [false, true]) {
            const element = surface.renderedText(source, setup({ values: { '{{user}}': '<b>Ann</b>' }, grammar: { encodeTags } }));
            expect(element.querySelector('code .macro-value')?.textContent).toBe('<b>Ann</b>');
            expect(element.textContent).toContain('**literal**');
            expect(element.querySelector('b, strong')).toBeNull();
        }
    });

    test('renders line breaks and whitespace as written', () => {
        expect(renderHtml('one\ntwo')).toBe('<p>one\ntwo</p>');
        expect(renderHtml('a\n\nb')).toBe('<p>a</p><p>b</p>');
    });

    test('renders dialogue quotes with their quote marks', () => {
        expect(renderHtml('He said "hi" and «salut».')).toBe('<p>He said <q>"hi"</q> and <q>«salut»</q>.</p>');
        expect(renderHtml('"open\nclose"')).toBe('<p>"open\nclose"</p>');
    });

    test('renders strikethrough and bare URLs as links', () => {
        expect(renderHtml('a ~b~ ~~c~~')).toBe('<p>a ~b~ <del>c</del></p>');
        expect(renderHtml('la la~ la~')).toBe('<p>la la~ la~</p>');
        expect(renderHtml('see https://x.y/z_.')).toBe('<p>see <a href="https://x.y/z_" target="_blank" rel="noopener">https://x.y/z_</a>.</p>');
    });

    test('renders emoji shortcodes and keeps unknown ones', () => {
        expect(renderHtml('ok :+1: :nope:')).toBe('<p>ok <span>👍</span> :nope:</p>');
    });

    test('renders a name macro as its value when known, and any other as text', () => {
        const values = { '{{user}}': 'Ann', '{{ Group }}': '' };
        expect(renderHtml('{{user}} {{time}} {{ Group }} {{*x*}}', { values })).toBe(
            '<p><span class="macro-pill macro-pill-mention macro-value" data-macro-category="names" data-macro-name="user" data-macro-source="{{user}}">Ann</span> {{time}} '
            + '<span class="macro-pill macro-pill-empty macro-value" data-macro-category="names" data-macro-name="Group" data-macro-source="{{ Group }}" data-macro-note="Sends nothing"><i class="macro-pill-icon fa-solid fa-user" aria-hidden="true"></i>Group</span> {{<em>x</em>}}</p>',
        );
    });

    test('renders image dimensions only when written', () => {
        expect(renderHtml('![a](i.png =100x50)')).toBe('<p><img alt="a" src="i.png" width="100" height="50"></p>');
        expect(renderHtml('![a](i.png)')).toBe('<p><img alt="a" src="i.png"></p>');
    });

    test('hides media from other sites unless allowed', () => {
        expect(renderHtml('![a](https://e.x/i.png)', { mediaAllowed: false })).toBe('<p><img hidden=""></p>');
        expect(renderHtml('<video src="https://e.x/v.mp4"></video>', { mediaAllowed: false })).toBe('<div class="html-block"><video hidden=""></video></div>');
        expect(renderHtml('<video src="https://e.x/v.mp4" autoplay></video>')).toBe('<div class="html-block"><video src="https://e.x/v.mp4"></video></div>');
        expect(renderHtml('<video src="v.mp4" autoplay></video>', { autoplay: true })).toBe('<div class="html-block"><video src="v.mp4" autoplay=""></video></div>');
    });

    test('prefixes classes and renders rejected markup as text', () => {
        expect(renderHtml('a <span class="big fa-solid">b</span>')).toBe('<p>a <span class="custom-big fa-solid">b</span></p>');
        expect(renderHtml('<b onclick="x()">b</b>')).toBe('<p><b>b</b></p>');
        expect(renderHtml('x <script>alert(1)</script>')).toBe('<p>x &lt;script&gt;alert(1)&lt;/script&gt;</p>');
    });

    test('limits a style element to message text', () => {
        expect(renderHtml('<style>@import url(x.css);\n.box { color: red }</style>')).toBe(
            '<div class="html-block"><style>.mes_text .custom-box {\n  color: red;\n}</style></div>',
        );
    });

    test('draws a style element written inside a line, with the text around it', () => {
        expect(renderHtml('Zero <style>.x { color: red }</style> one *two*')).toBe(
            '<p>Zero <style>.mes_text .custom-x {\n  color: red;\n}</style> one <em>two</em></p>',
        );
        expect(renderHtml('a <style>* { margin: 0 } .y > * { color: red }</style>\n<b>b</b>')).toBe(
            '<p>a <style>.mes_text * {\n  margin: 0;\n}\n\n.mes_text .custom-y > * {\n  color: red;\n}</style>\n<b>b</b></p>',
        );
    });

    test('keeps the content of a raw text element inside a line as written', () => {
        expect(renderHtml('x <textarea>*a* <b></textarea> y')).toBe('<p>x <textarea>*a* &lt;b&gt;</textarea> y</p>');
    });

    test('closes an uppercase style element on its own line', () => {
        expect(renderHtml('<STYLE>.box { color: red }</STYLE>')).toBe(
            '<div class="html-block"><style>.mes_text .custom-box {\n  color: red;\n}</style></div>',
        );
    });

    test('closes an uppercase style element inside a line', () => {
        expect(renderHtml('Zero <STYLE>.x { color: red }</STYLE> one *two*')).toBe(
            '<p>Zero <style>.mes_text .custom-x {\n  color: red;\n}</style> one <em>two</em></p>',
        );
    });

    test('closes a style element at a close tag in another letter case', () => {
        expect(renderHtml('Zero <style>.x { color: red }</STYLE> one')).toBe(
            '<p>Zero <style>.mes_text .custom-x {\n  color: red;\n}</style> one</p>',
        );
    });

    test('keeps the content of an uppercase textarea inside a line as written', () => {
        expect(renderHtml('x <TEXTAREA>*a*</TEXTAREA> y')).toBe('<p>x <textarea>*a*</textarea> y</p>');
    });

    test('renders an uppercase script element as text, like a lowercase one', () => {
        expect(renderHtml('x <SCRIPT>alert(1)</SCRIPT>')).toBe('<p>x &lt;SCRIPT&gt;alert(1)&lt;/SCRIPT&gt;</p>');
    });

    test('draws a style element without its close tag as before', () => {
        expect(renderHtml('x <style>.a { color: red }')).toBe('<p>x <style></style>.a { color: red }</p>');
    });

    test('marks the element a text is drawn in with its scope', () => {
        const element = surface.renderedText('x', { ...setup(), scopeClass: 'text-scope-7' });
        expect(element.classList.contains('text-scope-7')).toBe(true);
        expect(element.classList.contains('chat-text')).toBe(true);
    });

    test('renders HTML blocks with HTML whitespace or markdown', () => {
        expect(renderHtml('<div class="k">\n\n  <i>x</i>\n\n</div>')).toBe('<div class="html-block"><div class="custom-k">\n  <i>x</i>\n</div></div>');
        expect(renderHtml('<div markdown="1">\n*hi*\n</div>')).toBe('<div><p><em>hi</em></p></div>');
    });

    test('renders macros in HTML blocks and attributes as values', () => {
        const values = { '{{user}}': '<b>Ann</b>', '{{char}}': 'Bo' };
        expect(renderHtml('<div class="k">Hi {{user}}, <i>{{char}}</i>.</div>', { values })).toBe(
            '<div class="html-block"><div class="custom-k">Hi <span class="macro-pill macro-pill-mention macro-value" data-macro-category="names" data-macro-name="user" data-macro-source="{{user}}">&lt;b&gt;Ann&lt;/b&gt;</span>, '
            + '<i><span class="macro-pill macro-pill-mention macro-value" data-macro-category="names" data-macro-name="char" data-macro-source="{{char}}">Bo</span></i>.</div></div>',
        );
        expect(renderHtml('<div title="{{user}}">x</div>', { values })).toBe('<div class="html-block"><div title="<b>Ann</b>">x</div></div>');
        expect(renderHtml('Hi <span title="{{user}} &amp; {{char}}">x</span> ![{{char}}](a.png "{{user}}") [go]({{char}} "{{random::a::b}}")', { values })).toBe(
            '<p>Hi <span title="<b>Ann</b> &amp; Bo">x</span> <img alt="Bo" src="a.png" title="<b>Ann</b>"> <a href="Bo" title="{{random::a::b}}" target="_blank" rel="noopener">go</a></p>',
        );
    });

    test('renders macros in model text as written', () => {
        const values = { '{{user}}': 'Ann' };
        const text = 'Mine {{user}} <i title="{{user}}">a</i>. Model {{user}} <i title="{{user}}">b</i>.';
        const authorship = { generated: [[text.indexOf('Model'), text.length]] };
        const html = renderHtml(text, { values, authorship });
        expect(html).toContain('Mine <span class="macro-pill macro-pill-mention macro-value"');
        expect(html).toContain('<i title="Ann">a</i>');
        expect(html).toContain('Model <span>{{user}}</span> <i title="{{user}}">b</i>');
    });

    test('renders HTML after a comment on its line', () => {
        expect(renderHtml('<!-- note --><div>third</div>')).toBe('<div class="html-block"><div>third</div></div>');
    });

    test('renders HTML as written when tags are shown as text', () => {
        expect(renderHtml('a <b>b</b>', { grammar: { encodeTags: true } })).toBe('<p>a &lt;b&gt;b&lt;/b&gt;</p>');
    });

    test('renders reasoning markers in a body as text', () => {
        const grammar = { reasoningMarkers: ['<think>', '</think>'] };
        expect(renderHtml('<think>\n*plan*\n</think>\nreply', { grammar })).toBe('<p>&lt;think&gt;</p><p><em>plan</em></p><p>&lt;/think&gt;</p><p>reply</p>');
        expect(renderHtml('a <think> b', { grammar })).toBe('<p>a &lt;think&gt; b</p>');
    });

    test('renders a reasoning marker in an HTML block as text', () => {
        const grammar = { reasoningMarkers: ['<think>', '</think>'] };
        const element = surface.renderedText('<div>\n<think>\n*plan*\n</think>\n</div>', setup({ grammar }));
        expect(element.querySelector('div > div')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('<think> *plan* </think>');
        expect(renderHtml('<div>a </think> b</div>', { grammar })).toBe('<div class="html-block"><div>a &lt;/think&gt; b</div></div>');
    });

    test('resolves reference links and sized images', () => {
        expect(renderHtml('[a][r] ![i][s]\n\n[r]: http://x.y "T"\n[s]: /i.png =10x20')).toBe(
            '<p><a href="http://x.y" title="T" target="_blank" rel="noopener">a</a> <img alt="i" src="/i.png" width="10" height="20"></p>',
        );
        expect(renderHtml('[nothing][here]')).toBe('<p>[nothing][here]</p>');
    });

    test('renders inline SVG in the SVG namespace', () => {
        const element = surface.renderedText('<svg viewBox="0 0 2 2" onload="x()"><circle r="1" onclick="y()"/><image href="https://e.x/a.png"/></svg>', setup({ mediaAllowed: false }));
        const svg = element.querySelector('svg');
        expect(svg?.namespaceURI).toBe('http://www.w3.org/2000/svg');
        expect(svg?.getAttribute('viewBox')).toBe('0 0 2 2');
        expect(svg?.hasAttribute('onload')).toBe(false);
        expect(svg?.querySelector('circle')?.hasAttribute('onclick')).toBe(false);
        expect(svg?.querySelector('image')?.hasAttribute('hidden')).toBe(true);
    });

    test('keeps escaped lines out of markdown', () => {
        expect(renderHtml('***\n---', { grammar: { escapeLines: ['***'] } })).toBe('<p>***</p><hr>');
    });

    test('highlights code blocks', () => {
        expect(renderHtml('```js\nlet x = 1\n```')).toBe(
            '<pre data-language="js"><code class="hljs"><span class="hljs-keyword">let</span> x = <span class="hljs-number">1</span></code></pre>',
        );
    });
});

describe('chat text range marks', () => {
    test('marks the words lore activation matched', () => {
        const text = 'She lit the *old lantern* by the harbour.';
        const at = (/** @type {string} */ word) => [text.indexOf(word), text.indexOf(word) + word.length];
        const of = hashes.getStringHash(text);
        const reply = {
            node_id: 'r',
            extra: {
                activations: {
                    entries: [
                        { keys: [{ in: [{ node: 'm', of, spans: [at('old lantern')] }] }] },
                        { keys: [{ in: [{ node: 'm', of, spans: [at('lantern'), at('harbour')] }] }] },
                    ],
                },
            },
        };
        const marks = lore.loreMarksOf([reply], 'r');
        const ranges = lore.loreMarkRanges(marks, 'm', text);
        const element = surface.renderedText(text, { ...setup(), overlays: () => [overlayOf(ranges)] });
        expect([...element.querySelectorAll('.lore-mark')].map(mark => [mark.textContent, mark.getAttribute('data-lore')])).toEqual([
            ['old ', '0'],
            ['lantern', '0 1'],
            ['harbour', '1'],
        ]);
        expect(element.querySelector('em')?.textContent).toBe('old lantern');
        expect(lore.loreMarkRanges(marks, 'm', `${text} more`)).toEqual([]);
    });

    test('marks the words that brought in each reply\'s entries', () => {
        const text = 'The lantern by the harbour.';
        const at = (/** @type {string} */ word) => [text.indexOf(word), text.indexOf(word) + word.length];
        const of = hashes.getStringHash(text);
        const replyOf = (/** @type {string} */ node_id, /** @type {number[][]} */ spans) => ({
            node_id,
            extra: { activations: { entries: [{ keys: [{ in: [{ node: 'm', of, spans }] }] }] } },
        });
        const marks = lore.loreMarksOf([replyOf('a', [at('lantern'), at('harbour')]), replyOf('b', [at('harbour')])], 'b');
        expect(lore.loreMarkRanges(marks, 'm', text).map(range => [text.slice(range.from, range.to), range.class, range.attributes?.['data-lore-reply']])).toEqual([
            ['lantern', 'lore-mark trigger-mark trigger-mark-earlier', 'a'],
            ['harbour', 'lore-mark trigger-mark', 'b'],
        ]);
        expect(lore.loreMarkRanges(marks, 'other', text)).toEqual([]);
    });

    test('marks search matches across elements', () => {
        const element = surface.renderedText('a **bold** word', { ...setup(), overlays: () => [overlayOf([{ from: 4, to: 13, class: 'match' }])] });
        expect(element.innerHTML).toBe('<p>a <strong><span class="match">bold</span></strong><span class="match"> wo</span>rd</p>');
    });

    test('does not treat a link title as dialogue', () => {
        expect(renderHtml('[a](u "quoted title")')).toBe('<p><a href="u" title="quoted title" target="_blank" rel="noopener">a</a></p>');
    });
});

describe('name macros in chat text', () => {
    /**
     * @param {string} text
     * @returns {string[]} the macro nodes the grammar finds, as `Name:source`
     */
    function macroNodes(text) {
        /** @type {string[]} */
        const found = [];
        surface.grammarOf({}).parse(text).iterate({
            enter: (node) => {
                if (node.name === 'Macro') found.push(`${node.name}:${text.slice(node.from, node.to)}`);
            },
        });
        return found;
    }

    test('finds only the name macros', () => {
        expect(macroNodes('{{#if a}}{{user}}{{else}}{{ CHAR }}{{/if}} {{group}}')).toEqual(['Macro:{{user}}', 'Macro:{{ CHAR }}', 'Macro:{{group}}']);
        expect(macroNodes('{{// note}} {{elsewhere}} {{random::a}} {{user::x}} {{charx}}')).toEqual([]);
    });

    test.each([
        '{{user}}',
        '{{outer::{{user}}}}',
        '{{#if a}}{{user}}{{else}}{{char}}{{/if}}',
        '{{// note}} {{elsewhere}}',
        '{{broken\n\n{{user}}',
    ])('uses the same macro grammar in HTML text (%s)', source => {
        const macrosIn = (text) => [...surface.renderedText(text, setup()).querySelectorAll('.macro-value')]
            .map(node => node.getAttribute('data-macro-source') ?? node.textContent);
        expect(macrosIn('<div>before ' + source + ' after</div>')).toEqual(macrosIn('before ' + source + ' after'));
    });

    test('keeps Markdown literal in HTML text while parsing macros there', () => {
        const html = renderHtml('<div>**bold** `code` [link](url) {{user}}</div>', { values: { '{{user}}': 'Ann' } });
        expect(html).toContain('**bold** `code` [link](url) ');
        expect(html).toContain('data-macro-source="{{user}}">Ann</span>');
        expect(html).not.toMatch(/<(?:p|strong|code|a)[ >]/);
    });

    test('renders a Handlebars block tag as text', () => {
        const html = renderHtml('{{#if a}}Hi {{user}}{{else}}no{{/if}}', { values: { '{{user}}': 'Ann' } });
        expect(html).toBe(
            '<p>{{#if a}}Hi '
            + '<span class="macro-pill macro-pill-mention macro-value" data-macro-category="names" data-macro-name="user" data-macro-source="{{user}}">Ann</span>'
            + '{{else}}no{{/if}}</p>',
        );
    });
});

describe('editor macro pill', () => {
    test('renders as a pill whatever its value', () => {
        const pill = macros.macroPills({ get: source => ({ '{{char}}': 'Mac', '{{input}}': null })[source], about: () => undefined }, () => null, translate, () => false);
        const renderHtml = (/** @type {string} */ source) => /** @type {HTMLElement} */ (pill(source)?.draw());
        expect(renderHtml('{{char}}').className).toBe('macro-pill macro-pill-mention');
        expect(renderHtml('{{char}}').textContent).toBe('Mac');
        expect(renderHtml('{{input}}').getAttribute('data-macro-note')).toBe('Filled in when sent');
        const unknown = renderHtml('{{random::a::b}}');
        expect(unknown.className).toBe('macro-pill macro-pill-unknown');
        expect(unknown.textContent).toBe('random · a · b');
        expect(unknown.hasAttribute('data-macro-note')).toBe(false);
        expect(macros.macroPills({ get: () => 'x', about: () => undefined }, () => null, translate, () => true)('{{char}}')).toBeUndefined();
    });
});

describe('chat text positions', () => {
    test('maps a rendered place to its source position', () => {
        const source = 'Some *em* and {{user}} **strong** target.';
        const element = surface.renderedText(source, setup({ values: { '{{user}}': 'Ann' } }));
        const walker = document.createTreeWalker(element, 4);
        /** @type {Node | null} */
        let node = walker.nextNode();
        while (node && !node.textContent?.includes('target')) node = walker.nextNode();
        expect(node && surface.sourcePositionAt(node, ' target'.indexOf('get'))).toBe(source.indexOf('get'));
        const value = element.querySelector('.macro-value')?.firstChild;
        expect(value && surface.sourcePositionAt(value, 1)).toBe(source.indexOf('{{user}}'));
        expect(surface.sourcePositionAt(document.createTextNode('elsewhere'), 0)).toBeUndefined();
    });
});

describe('chat text clicks', () => {
    /**
     * @param {string} html what the text is drawn as
     * @param {string} selector the element in it clicked
     * @param {{ before?: (event: Event) => void, outside?: string, type?: 'click' | 'dblclick', clickToEdit?: boolean }} [options] before: a
     * handler the click reaches first; outside: markup the text is drawn inside, its slot an element with id slot; type:
     * a double-click unless given
     * @returns {number | null} the edit the click starts
     */
    function clicked(html, selector, { before, outside, type = 'dblclick', clickToEdit = false } = {}) {
        const page = document.createElement('div');
        page.innerHTML = outside ?? '<div id="slot"></div>';
        const rendered = /** @type {HTMLElement} */ (page.querySelector('#slot'));
        rendered.innerHTML = html;
        const target = /** @type {HTMLElement} */ (rendered.querySelector(selector));
        if (before) target.addEventListener(type, before);
        /** @type {number | null | undefined} */
        let at;
        rendered.addEventListener(type, event => { at = surface.editPosition(/** @type {MouseEvent} */ (event), rendered, clickToEdit); });
        target.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true }));
        return /** @type {number | null} */ (at);
    }

    test('starts an edit on text', () => {
        expect(clicked('<p><b>text</b></p>', 'b')).not.toBeNull();
    });

    test('starts an edit on a single click when requested', () => {
        expect(clicked('<p><b>text</b></p>', 'b', { type: 'click', clickToEdit: true })).not.toBeNull();
    });

    test('starts no edit on a single click', () => {
        expect(clicked('<p><b>text</b></p>', 'b', { type: 'click' })).toBeNull();
    });

    test('starts no edit when a handler handled it', () => {
        expect(clicked('<p><img src="x.png"></p>', 'img', { before: event => event.preventDefault() })).toBeNull();
        expect(clicked('<p><span class="lore-mark">text</span></p>', 'span', { before: event => event.preventDefault() })).toBeNull();
    });

    test('starts no edit on interactive content', () => {
        const interactive = [
            '<a href="u"><b>x</b></a>', '<audio controls><b>x</b></audio>', '<video controls><b>x</b></video>',
            '<button><b>x</b></button>', '<details><summary><b>x</b></summary>body</details>', '<embed>', '<iframe></iframe>',
            '<img usemap="#m">', '<input>', '<label><b>x</b></label>', '<select></select>', '<textarea></textarea>',
        ];
        for (const html of interactive) {
            const selector = html.includes('<b>') ? 'b' : html.match(/^<(\w+)/)?.[1] ?? '';
            expect([html, clicked(html, selector)]).toEqual([html, null]);
        }
    });

    test('starts an edit on lookalike interactive content', () => {
        const inert = [
            '<a><b>x</b></a>', '<audio><b>x</b></audio>', '<img src="x.png">', '<input type="hidden">',
            '<details><summary>open</summary><b>body</b></details>',
            '<details><summary>open</summary><summary><b>x</b></summary></details>',
        ];
        for (const html of inert) {
            const selector = html.includes('<b>') ? 'b' : html.match(/^<(\w+)/)?.[1] ?? '';
            expect([html, clicked(html, selector)]).not.toEqual([html, null]);
        }
    });

    test('starts an edit inside interactive content around the text', () => {
        expect(clicked('<p><b>text</b></p>', 'b', { outside: '<label><div id="slot"></div></label>' })).not.toBeNull();
    });
});

describe('chat text image clicks', () => {
    /**
     * @param {string} html the text, an image in it
     * @param {'click' | 'dblclick'} [type]
     * @returns {{ shown: string[], prevented: boolean, edit: number | null }} what the lightbox showed, whether the
     *   browser was told not to act on the click, and the edit it starts
     */
    async function clickImage(html, type = 'click') {
        const { initImageLightbox, onLightboxImageClick } = await import('../public/scripts/image-lightbox.js');
        /** @type {string[]} */
        const openedUrls = [];
        initImageLightbox(url => openedUrls.push(url));
        const rendered = document.createElement('div');
        rendered.innerHTML = html;
        const image = /** @type {HTMLImageElement} */ (rendered.querySelector('img'));
        image.addEventListener(type, (event) => {
            const jq = {
                type,
                delegateTarget: rendered,
                isDefaultPrevented: () => event.defaultPrevented,
                preventDefault: () => event.preventDefault(),
                stopPropagation: () => {},
            };
            onLightboxImageClick.call(image, /** @type {any} */ (jq));
        });
        /** @type {number | null} */
        let edit = null;
        rendered.addEventListener(type, event => { edit = surface.editPosition(/** @type {MouseEvent} */ (event), rendered); });
        const event = new window.MouseEvent(type, { bubbles: true, cancelable: true });
        image.dispatchEvent(event);
        return { openedUrls, prevented: event.defaultPrevented, edit };
    }

    test('opens the lightbox without an edit', async () => {
        const { openedUrls, prevented, edit } = await clickImage('<p><img src="http://localhost:8000/x.png"></p>');
        expect(openedUrls).toEqual(['http://localhost:8000/x.png']);
        expect(prevented).toBe(true);
        expect(edit).toBeNull();
    });

    test('opens one lightbox on a double-click', async () => {
        const { openedUrls, prevented, edit } = await clickImage('<p><img src="http://localhost:8000/x.png"></p>', 'dblclick');
        expect(openedUrls).toEqual([]);
        expect(prevented).toBe(true);
        expect(edit).toBeNull();
    });

    test('follows a link around the image', async () => {
        const { openedUrls, prevented, edit } = await clickImage('<p><a href="http://example.com/"><img src="http://localhost:8000/x.png"></a></p>');
        expect(openedUrls).toEqual([]);
        expect(prevented).toBe(false);
        expect(edit).toBeNull();
    });
});

describe('chat text settings changes', () => {
    /** A setup that reads `encodeTags` from a setting, as the chat's do */
    const settings = { encodeTags: false };
    /** @returns {import('../public/scripts/chat-text/surface.js').TextSetup} */
    const live = () => ({ ...setup({ grammar: { encodeTags: settings.encodeTags } }), now: live });

    test('rerenders visible texts at once', () => {
        settings.encodeTags = false;
        const container = document.createElement('div');
        document.body.append(container);
        surface.showText(container, 'a <b>bold</b> word', live());
        const own = surface.textReader(live());
        const holder = document.createElement('div');
        holder.append(own.element);
        document.body.append(holder);
        own.show('another <b>bold</b> word');
        expect(container.querySelector('b')).not.toBeNull();
        expect(holder.querySelector('b')).not.toBeNull();

        settings.encodeTags = true;
        surface.textSettingsChanged();
        expect(container.querySelector('b')).toBeNull();
        expect(container.textContent).toContain('<b>bold</b>');
        expect(holder.querySelector('b')).toBeNull();
        expect(holder.firstChild).toBe(own.element);
        expect(holder.textContent).toContain('another <b>bold</b> word');

        own.show('shown <b>after</b>');
        expect(holder.textContent).toContain('shown <b>after</b>');
        own.stop();
        container.remove();
        holder.remove();
    });

    test('rerenders a detached text when shown again', () => {
        settings.encodeTags = false;
        const container = document.createElement('div');
        surface.showText(container, 'a <b>bold</b> word', live());
        settings.encodeTags = true;
        surface.textSettingsChanged();
        expect(container.querySelector('b')).not.toBeNull();
        surface.showText(container, 'a <b>bold</b> word', live());
        expect(container.querySelector('b')).toBeNull();
    });
});

describe('chat text in a container', () => {
    test('rerenders only what streamed additions changed', () => {
        const container = document.createElement('div');
        const at = setup();
        surface.showText(container, 'first\n\nsec', at);
        const first = container.querySelector('p');
        surface.showText(container, 'first\n\nsecond', at);
        const [kept, last] = container.querySelectorAll('p');
        expect(kept).toBe(first);
        expect(last?.textContent).toBe('second');
    });

    test('appends nothing to unclosed marks while streaming', () => {
        const container = document.createElement('div');
        surface.showText(container, 'a *b', setup());
        expect(container.innerHTML).toBe('<div class="chat-text"><p>a *b</p></div>');
    });
});
