import { describe, test, expect, jest, beforeAll, mock } from 'bun:test';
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
 * @param {readonly import('@pterror/interact-text/viewer').Range[]} ranges
 * @returns {import('@pterror/interact-text/viewer').Overlay}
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
 * @returns {string} innerHTML of renderedText(text)
 */
function renderHtml(text, options) {
    return surface.renderedText(text, setup(options)).innerHTML;
}

describe('renderedText', () => {
    test('showText with fade: true wraps only the appended text in .text-fade-in', () => {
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
    ])('renders macro values inside code, with and without encodeTags (%s)', source => {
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

    test('wraps single-line dialogue quotes in <q>', () => {
        expect(renderHtml('He said "hi" and «salut».')).toBe('<p>He said <q>"hi"</q> and <q>«salut»</q>.</p>');
        expect(renderHtml('"open\nclose"')).toBe('<p>"open\nclose"</p>');
    });

    test('renders ~~ as <del> (single ~ stays text) and bare URLs as links', () => {
        expect(renderHtml('a ~b~ ~~c~~')).toBe('<p>a ~b~ <del>c</del></p>');
        expect(renderHtml('la la~ la~')).toBe('<p>la la~ la~</p>');
        expect(renderHtml('see https://x.y/z_.')).toBe('<p>see <a href="https://x.y/z_" target="_blank" rel="noopener">https://x.y/z_</a>.</p>');
    });

    test('renders emoji shortcodes and keeps unknown ones', () => {
        expect(renderHtml('ok :+1: :nope:')).toBe('<p>ok <span>👍</span> :nope:</p>');
    });

    test('renders name macros as pills and other macros as text', () => {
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

    test('hides external media unless mediaAllowed; keeps autoplay only with autoplay', () => {
        expect(renderHtml('![a](https://e.x/i.png)', { mediaAllowed: false })).toBe('<p><img hidden=""></p>');
        expect(renderHtml('<video src="https://e.x/v.mp4"></video>', { mediaAllowed: false })).toBe('<div class="html-block"><video hidden=""></video></div>');
        expect(renderHtml('<video src="https://e.x/v.mp4" autoplay></video>')).toBe('<div class="html-block"><video src="https://e.x/v.mp4"></video></div>');
        expect(renderHtml('<video src="v.mp4" autoplay></video>', { autoplay: true })).toBe('<div class="html-block"><video src="v.mp4" autoplay=""></video></div>');
    });

    test('prefixes classes with custom-, strips handlers, renders <script> as text', () => {
        expect(renderHtml('a <span class="big fa-solid">b</span>')).toBe('<p>a <span class="custom-big fa-solid">b</span></p>');
        expect(renderHtml('<b onclick="x()">b</b>')).toBe('<p><b>b</b></p>');
        expect(renderHtml('x <script>alert(1)</script>')).toBe('<p>x &lt;script&gt;alert(1)&lt;/script&gt;</p>');
    });

    test('scopes <style> rules to .mes_text and drops @import', () => {
        expect(renderHtml('<style>@import url(x.css);\n.box { color: red }</style>')).toBe(
            '<div class="html-block"><style>.mes_text .custom-box {\n  color: red;\n}</style></div>',
        );
    });

    test('renders an inline <style> with the text around it', () => {
        expect(renderHtml('Zero <style>.x { color: red }</style> one *two*')).toBe(
            '<p>Zero <style>.mes_text .custom-x {\n  color: red;\n}</style> one <em>two</em></p>',
        );
        expect(renderHtml('a <style>* { margin: 0 } .y > * { color: red }</style>\n<b>b</b>')).toBe(
            '<p>a <style>.mes_text * {\n  margin: 0;\n}\n\n.mes_text .custom-y > * {\n  color: red;\n}</style>\n<b>b</b></p>',
        );
    });

    test('keeps inline <textarea> content as written', () => {
        expect(renderHtml('x <textarea>*a* <b></textarea> y')).toBe('<p>x <textarea>*a* &lt;b&gt;</textarea> y</p>');
    });

    test('closes a block <STYLE>', () => {
        expect(renderHtml('<STYLE>.box { color: red }</STYLE>')).toBe(
            '<div class="html-block"><style>.mes_text .custom-box {\n  color: red;\n}</style></div>',
        );
    });

    test('closes an inline <STYLE>', () => {
        expect(renderHtml('Zero <STYLE>.x { color: red }</STYLE> one *two*')).toBe(
            '<p>Zero <style>.mes_text .custom-x {\n  color: red;\n}</style> one <em>two</em></p>',
        );
    });

    test('closes <style> at </STYLE>', () => {
        expect(renderHtml('Zero <style>.x { color: red }</STYLE> one')).toBe(
            '<p>Zero <style>.mes_text .custom-x {\n  color: red;\n}</style> one</p>',
        );
    });

    test('keeps inline <TEXTAREA> content as written', () => {
        expect(renderHtml('x <TEXTAREA>*a*</TEXTAREA> y')).toBe('<p>x <textarea>*a*</textarea> y</p>');
    });

    test('renders <SCRIPT> as text, like <script>', () => {
        expect(renderHtml('x <SCRIPT>alert(1)</SCRIPT>')).toBe('<p>x &lt;SCRIPT&gt;alert(1)&lt;/SCRIPT&gt;</p>');
    });

    test('renders an unclosed <style> as an empty style followed by text', () => {
        expect(renderHtml('x <style>.a { color: red }')).toBe('<p>x <style></style>.a { color: red }</p>');
    });

    test('adds scopeClass and chat-text to the root element', () => {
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

    test('leaves macros in generated authorship ranges as written', () => {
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

    test('escapes HTML with encodeTags', () => {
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

    test('leaves escapeLines lines unparsed', () => {
        expect(renderHtml('***\n---', { grammar: { escapeLines: ['***'] } })).toBe('<p>***</p><hr>');
    });

    test('highlights code blocks', () => {
        expect(renderHtml('```js\nlet x = 1\n```')).toBe(
            '<pre data-language="js"><code class="hljs"><span class="hljs-keyword">let</span> x = <span class="hljs-number">1</span></code></pre>',
        );
    });
});

describe('loreMarkRanges and overlays', () => {
    test('marks activation key spans; none when the text hash differs', () => {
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

    test('marks earlier replies\' spans with trigger-mark-earlier', () => {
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

    test('an overlay range spans across elements', () => {
        const element = surface.renderedText('a **bold** word', { ...setup(), overlays: () => [overlayOf([{ from: 4, to: 13, class: 'match' }])] });
        expect(element.innerHTML).toBe('<p>a <strong><span class="match">bold</span></strong><span class="match"> wo</span>rd</p>');
    });

    test('adds no <q> for a quoted link title', () => {
        expect(renderHtml('[a](u "quoted title")')).toBe('<p><a href="u" title="quoted title" target="_blank" rel="noopener">a</a></p>');
    });
});

describe('grammarOf name macros', () => {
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

    test('parses only name macros as Macro nodes', () => {
        expect(macroNodes('{{#if a}}{{user}}{{else}}{{ CHAR }}{{/if}} {{group}}')).toEqual(['Macro:{{user}}', 'Macro:{{ CHAR }}', 'Macro:{{group}}']);
        expect(macroNodes('{{// note}} {{elsewhere}} {{random::a}} {{user::x}} {{charx}}')).toEqual([]);
    });

    test.each([
        '{{user}}',
        '{{outer::{{user}}}}',
        '{{#if a}}{{user}}{{else}}{{char}}{{/if}}',
        '{{// note}} {{elsewhere}}',
        '{{broken\n\n{{user}}',
    ])('finds the same macros in HTML text as in markdown (%s)', source => {
        const macrosIn = (text) => [...surface.renderedText(text, setup()).querySelectorAll('.macro-value')]
            .map(node => node.getAttribute('data-macro-source') ?? node.textContent);
        expect(macrosIn('<div>before ' + source + ' after</div>')).toEqual(macrosIn('before ' + source + ' after'));
    });

    test('keeps markdown literal in HTML text but parses macros', () => {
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

describe('macroPills', () => {
    test('draws a pill for known, empty and unknown macros; undefined with rawMacros', () => {
        const pill = macros.macroPills({ get: source => ({ '{{char}}': 'Mac', '{{input}}': null })[source], about: () => undefined }, () => null, translate, () => false);
        const renderHtml = (/** @type {string} */ source) => /** @type {HTMLElement} */ (pill(source)?.toDOM());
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

describe('sourcePositionAt', () => {
    test('maps a rendered text offset to its source offset; undefined outside', () => {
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

describe('editPosition', () => {
    /**
     * @param {string} html rendered text HTML
     * @param {string} selector element to click
     * @param {{ before?: (event: Event) => void, outside?: string, type?: 'click' | 'dblclick' }} [options] before: a
     * listener on the target that runs first; outside: wrapper markup with a #slot element for the text; type: defaults
     * to dblclick
     * @returns {number | null} editPosition's result
     */
    function clicked(html, selector, { before, outside, type = 'dblclick' } = {}) {
        const page = document.createElement('div');
        page.innerHTML = outside ?? '<div id="slot"></div>';
        const rendered = /** @type {HTMLElement} */ (page.querySelector('#slot'));
        rendered.innerHTML = html;
        const target = /** @type {HTMLElement} */ (rendered.querySelector(selector));
        if (before) target.addEventListener(type, before);
        /** @type {number | null | undefined} */
        let at;
        rendered.addEventListener(type, event => { at = surface.editPosition(/** @type {MouseEvent} */ (event), rendered); });
        target.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true }));
        return /** @type {number | null} */ (at);
    }

    test('returns a position for a dblclick on text', () => {
        expect(clicked('<p><b>text</b></p>', 'b')).not.toBeNull();
    });

    test('returns a position for a click on text', () => {
        expect(clicked('<p><b>text</b></p>', 'b', { type: 'click' })).not.toBeNull();
    });

    test('returns null after a listener calls preventDefault', () => {
        expect(clicked('<p><img src="x.png"></p>', 'img', { before: event => event.preventDefault() })).toBeNull();
        expect(clicked('<p><span class="lore-mark">text</span></p>', 'span', { before: event => event.preventDefault() })).toBeNull();
    });

    test('returns null on interactive content', () => {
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

    test('returns a position on inert lookalikes of interactive content', () => {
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

    test('returns a position when interactive content wraps the text root', () => {
        expect(clicked('<p><b>text</b></p>', 'b', { outside: '<label><div id="slot"></div></label>' })).not.toBeNull();
    });
});

describe('onLightboxImageClick', () => {
    /**
     * @param {string} html text containing an img
     * @param {'click' | 'dblclick'} [type]
     * @returns {{ shown: string[], prevented: boolean, edit: number | null }} URLs the lightbox opened, whether
     *   preventDefault was called, and editPosition's result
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

    test('click opens the lightbox and starts no edit', async () => {
        const { openedUrls, prevented, edit } = await clickImage('<p><img src="http://localhost:8000/x.png"></p>');
        expect(openedUrls).toEqual(['http://localhost:8000/x.png']);
        expect(prevented).toBe(true);
        expect(edit).toBeNull();
    });

    test('dblclick opens no second lightbox and starts no edit', async () => {
        const { openedUrls, prevented, edit } = await clickImage('<p><img src="http://localhost:8000/x.png"></p>', 'dblclick');
        expect(openedUrls).toEqual([]);
        expect(prevented).toBe(true);
        expect(edit).toBeNull();
    });

    test('leaves a click on a linked image to the link', async () => {
        const { openedUrls, prevented, edit } = await clickImage('<p><a href="http://example.com/"><img src="http://localhost:8000/x.png"></a></p>');
        expect(openedUrls).toEqual([]);
        expect(prevented).toBe(false);
        expect(edit).toBeNull();
    });
});

describe('textSettingsChanged', () => {
    /** `live()` builds a TextSetup whose `now` rereads `settings.encodeTags`, like the chat's setups */
    const settings = { encodeTags: false };
    /** @returns {import('../public/scripts/chat-text/surface.js').TextSetup} */
    const live = () => ({ ...setup({ grammar: { encodeTags: settings.encodeTags } }), now: live });

    test('rerenders connected texts immediately', () => {
        settings.encodeTags = false;
        const container = document.createElement('div');
        document.body.append(container);
        surface.showText(container, 'a <b>bold</b> word', live());
        const own = surface.textReader(live());
        const holder = document.createElement('div');
        holder.append(own.element);
        document.body.append(holder);
        own.setText('another <b>bold</b> word');
        expect(container.querySelector('b')).not.toBeNull();
        expect(holder.querySelector('b')).not.toBeNull();

        settings.encodeTags = true;
        surface.textSettingsChanged();
        expect(container.querySelector('b')).toBeNull();
        expect(container.textContent).toContain('<b>bold</b>');
        expect(holder.querySelector('b')).toBeNull();
        expect(holder.firstChild).toBe(own.element);
        expect(holder.textContent).toContain('another <b>bold</b> word');

        own.setText('shown <b>after</b>');
        expect(holder.textContent).toContain('shown <b>after</b>');
        own.stop();
        container.remove();
        holder.remove();
    });

    test('rerenders a detached text at its next showText', () => {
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

describe('showText streaming', () => {
    test('keeps unchanged blocks when text is appended', () => {
        const container = document.createElement('div');
        const at = setup();
        surface.showText(container, 'first\n\nsec', at);
        const first = container.querySelector('p');
        surface.showText(container, 'first\n\nsecond', at);
        const [kept, last] = container.querySelectorAll('p');
        expect(kept).toBe(first);
        expect(last?.textContent).toBe('second');
    });

    test('renders an unclosed * as text', () => {
        const container = document.createElement('div');
        surface.showText(container, 'a *b', setup());
        expect(container.innerHTML).toBe('<div class="chat-text"><p>a *b</p></div>');
    });
});
