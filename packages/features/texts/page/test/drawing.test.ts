import { textString } from '@st/protocol/text';
import type { PersonAbout, TextVoice } from '@st/protocol/voice';
import { voice as voiced } from '@st/protocol/voice';
import { describe, expect, test, vi } from 'vite-plus/test';
import type { DialectOptions } from '../dialect.ts';
import { createDrawing } from '../drawing.ts';
import { namesOf } from '../names.ts';
import { createPills } from '../pills.ts';

const t = textString;

type Shown = {
    voice?: Partial<TextVoice>;
    names?: Record<string, string | null>;
    options?: DialectOptions;
    media?: boolean;
    autoplay?: boolean;
    fades?: boolean;
};

function stand({ names = {}, options = {}, media = true, autoplay = false, fades = true }: Shown = {}) {
    const now = { names, options, media, autoplay };
    const drawing = createDrawing({ pills: () => pills, t });
    const pills = createPills({ t, pictureOf: ({ url }) => url, about: drawing.plainly });
    let known = namesOf({ values: names, about: {} });
    const pill = vi.spyOn(pills, 'pill');
    const place = drawing.at({
        message: () => now.options,
        names: () => known,
        showing: {
            mediaAllowed: (present) => now.media && !present.includes('private'),
            autoplay: () => now.autoplay,
            fadesIn: () => fades,
        },
    });
    const shown = (source: string, voice: Partial<TextVoice> = {}) => {
        const host = document.createElement('div');
        const reader = place.reader(host);
        const show = (next: string, given = voice) => {
            reader.show(next, [], voiced({ reads: 'message', ...given }));
        };
        show(source);
        const html = () => host.firstElementChild!.innerHTML;
        return { host, reader, show, html };
    };
    return {
        drawing,
        pill,
        shown,
        change(next: Partial<typeof now>) {
            Object.assign(now, next);
            if (next.names !== undefined) known = namesOf({ values: next.names, about: {} });
            place.settingsChanged();
        },
    };
}

const html = (source: string, { voice = {}, ...options }: Shown = {}) => stand(options).shown(source, voice).html();
const NAMES = { '{{user}}': 'Ann', '{{char}}': 'Bo' };
const mention = (name: string, value: string) =>
    `<span class="macro-pill macro-pill-mention macro-value" data-macro-name="${name}" data-macro-category="names">${value}</span>`;
const LINK = 'target="_blank" rel="noopener"';

describe('markdown', () => {
    test.each([
        ['line breaks and spaces stay', 'one\ntwo', '<p>one\ntwo</p>'],
        ['blank lines part paragraphs', 'a\n\nb', '<p>a</p><p>b</p>'],
        ['a single ~ is text', 'la~ ~b~ ~~c~~', '<p>la~ ~b~ <del>c</del></p>'],
        [
            'addresses are links',
            'see https://x.y/z_.',
            `<p>see <a href="https://x.y/z_" ${LINK}>https://x.y/z_</a>.</p>`,
        ],
        ['emojis by name', 'ok :+1: :nope:', '<p>ok <span>👍</span> :nope:</p>'],
        ['image sizes', '![a](i.png =100x50)', '<p><img alt="a" src="i.png" width="100" height="50"></p>'],
        ['an open * is text', 'a *b', '<p>a *b</p>'],
        ['unknown references are text', '[nothing][here]', '<p>[nothing][here]</p>'],
        [
            'references',
            '[a][r] ![i][s]\n\n[r]: http://x.y "T"\n[s]: /i.png =10x20',
            `<p><a href="http://x.y" title="T" ${LINK}>a</a> <img alt="i" src="/i.png" width="10" height="20"></p>`,
        ],
        [
            'code is highlighted',
            '```js\nlet x = 1\n```',
            '<pre data-language="js"><code class="hljs"><span class="hljs-keyword">let</span> x = <span class="hljs-number">1</span></code></pre>',
        ],
    ])('%s', (_what, source, expected) => {
        expect(html(source)).toBe(expected);
    });

    test('quotes of speech, within a line, and not a title of a link', () => {
        const options = { dialogueQuotes: true };
        expect(html('He said "hi" and «salut».', { options })).toBe('<p>He said <q>"hi"</q> and <q>«salut»</q>.</p>');
        expect(html('"open\nclose"', { options })).toBe('<p>"open\nclose"</p>');
        expect(html('[a](u "a title")', { options })).toBe(`<p><a href="u" title="a title" ${LINK}>a</a></p>`);
    });

    test('lines that are left as they are, tags as text and marks of reasoning', () => {
        expect(html('***\n---', { options: { escapeLines: ['***'] } })).toBe('<p>***</p><hr>');
        expect(html('a <b>b</b>', { options: { encodeTags: true } })).toBe('<p>a &lt;b&gt;b&lt;/b&gt;</p>');
        const options: DialectOptions = { reasoningMarkers: ['<think>', '</think>'] };
        expect(html('<think>\n*plan*\n</think>\nreply', { options })).toBe(
            '<p>&lt;think&gt;</p><p><em>plan</em></p><p>&lt;/think&gt;</p><p>reply</p>',
        );
        expect(html('<div>a </think> b</div>', { options })).toBe(
            '<div class="html-block"><div>a &lt;/think&gt; b</div></div>',
        );
    });
});

describe('HTML', () => {
    test.each([
        [
            'classes of its own',
            'a <span class="big fa-solid">b</span>',
            '<p>a <span class="custom-big fa-solid">b</span></p>',
        ],
        ['no handlers', '<b onclick="x()">b</b>', '<p><b>b</b></p>'],
        ['scripts as text', 'x <SCRIPT>f()</SCRIPT>', '<p>x &lt;SCRIPT&gt;f()&lt;/SCRIPT&gt;</p>'],
        ['a text area as written', 'x <TEXTAREA>*a* <b></TEXTAREA> y', '<p>x <textarea>*a* &lt;b&gt;</textarea> y</p>'],
        ['an open style', 'x <style>.a { color: red }', '<p>x <style></style>.a { color: red }</p>'],
        ['after a comment', '<!-- note --><div>third</div>', '<div class="html-block"><div>third</div></div>'],
        ['markdown inside when asked', '<div markdown="1">\n*hi*\n</div>', '<div><p><em>hi</em></p></div>'],
    ])('%s', (_what, source, expected) => {
        expect(html(source)).toBe(expected);
    });

    test('styles reach only their text, or the texts of its place, and import nothing', () => {
        const source = 'Zero <STYLE>@import url(x.css); .x { color: red }</style> one *two*';
        const { host, html } = stand().shown(source);
        const own = [...host.firstElementChild!.classList].find((name) => name.startsWith('text-scope-'));
        expect(html()).toBe(`<p>Zero <style>.${own} .custom-x {\n  color: red;\n}</style> one <em>two</em></p>`);
        const placed = stand().shown(source, { place: 'a:1' });
        expect(placed.html()).toContain('.texts-of-a1 .custom-x {');
        expect(placed.host.firstElementChild!.classList.contains('texts-of-a1')).toBe(true);
    });

    test('drawings in SVG, without handlers', () => {
        const { host } = stand().shown('<svg viewBox="0 0 2 2" onload="x()"><circle r="1" onclick="y()"/></svg>');
        const svg = host.querySelector('svg')!;
        expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg');
        expect(svg.getAttribute('viewBox')).toBe('0 0 2 2');
        expect(svg.hasAttribute('onload') || svg.querySelector('circle')!.hasAttribute('onclick')).toBe(false);
    });

    test('videos start by themselves only where the user wants that', () => {
        const source = '<video src="v.mp4" autoplay></video>';
        const { shown, change } = stand();
        const { html } = shown(source);
        expect(html()).toBe('<div class="html-block"><video src="v.mp4"></video></div>');
        change({ autoplay: true });
        expect(html()).toBe('<div class="html-block"><video src="v.mp4" autoplay=""></video></div>');
    });
});

describe('what other sites hold', () => {
    const source = '![a](https://e.x/a.png) ![b](https://e.x/b.png) ![c](own.png)';
    const images = (host: HTMLElement) => [...host.querySelectorAll('img')].map((image) => image.getAttribute('src'));

    test('is asked for by a button, each by its own, in every text that has it', () => {
        const { shown } = stand({ media: false });
        const { host, reader } = shown(source);
        const [first] = host.querySelectorAll('button');
        expect(images(host)).toEqual(['own.png']);
        expect(first?.getAttribute('aria-label')).toBe('Show media from e.x');
        document.body.append(host);
        let position: number | null | undefined;
        host.addEventListener('click', (event) => (position = reader.pressed(event)));
        first?.click();
        host.remove();
        expect(images(host)).toEqual(['https://e.x/a.png', 'own.png']);
        expect(position).toBeNull();
        expect(images(shown(source).host)).toEqual(['https://e.x/a.png', 'own.png']);
    });

    test('loads by the settings, those of who is there, or by itself', () => {
        const { shown, change } = stand({ media: false });
        const { host, show } = shown(source);
        show(source, { outside: true });
        expect(images(host)).toHaveLength(3);
        show(source, {});
        expect(images(host)).toHaveLength(1);
        change({ media: true });
        expect(images(host)).toHaveLength(3);
        show(source, { present: ['open', 'private'] });
        expect(images(host)).toHaveLength(1);
    });

    test('a text can’t write the button itself', () => {
        const { host } = stand().shown('<button data-outside="[]">x</button>');
        expect(host.querySelector('button')?.hasAttribute('data-outside')).toBe(false);
    });

    test('pictures inside a drawing are left out', () => {
        const { host } = stand({ media: false }).shown('<svg><image href="https://e.x/a.png"/></svg>');
        expect(host.querySelector('image')?.hasAttribute('hidden')).toBe(true);
    });
});

describe('names', () => {
    test('are pills with what they stand for; other macros are text', () => {
        expect(html('{{user}} {{time}} {{*x*}} {{user::x}}', { names: NAMES })).toBe(
            `<p>${mention('user', 'Ann')} {{time}} {{<em>x</em>}} {{user::x}}</p>`,
        );
        expect(html('{{#if a}}{{ USER }}{{else}}no{{/if}}', { names: NAMES })).toBe(
            `<p>{{#if a}}${mention('user', 'Ann')}{{else}}no{{/if}}</p>`,
        );
    });

    test('a name that is empty, only known when sent, or not known', () => {
        const { host } = stand({ names: { '{{user}}': '', '{{char}}': null } }).shown('{{user}} {{char}} {{group}}');
        expect([...host.querySelectorAll('.macro-pill')].map((pill) => [pill.classList[1], pill.textContent])).toEqual([
            ['macro-pill-empty', 'user'],
            ['macro-pill-later', 'char'],
            ['macro-pill-unknown', 'group'],
        ]);
    });

    test.each(['```text\n**literal** {{user}}\n```', '    **literal** {{user}}', '`**literal** {{user}}`'])(
        'in code, which stays as written otherwise (%s)',
        (source) => {
            for (const encodeTags of [false, true]) {
                const { host } = stand({ names: { '{{user}}': '<b>Ann</b>' }, options: { encodeTags } }).shown(source);
                expect(host.querySelector('code .macro-value')?.textContent).toBe('<b>Ann</b>');
                expect(host.textContent).toContain('**literal**');
                expect(host.querySelector('b, strong')).toBeNull();
            }
        },
    );

    test('in HTML and attributes, as text', () => {
        const names = { '{{user}}': '<b>Ann</b>', '{{char}}': 'Bo' };
        expect(html('<div class="k">**Hi** {{user}}, <i>{{char}}</i>.</div>', { names })).toBe(
            `<div class="html-block"><div class="custom-k">**Hi** ${mention('user', '&lt;b&gt;Ann&lt;/b&gt;')}, <i>${mention('char', 'Bo')}</i>.</div></div>`,
        );
        const source = '<i title="{{user}} &amp; {{char}}">x</i> ![{{char}}](a.png "{{user}}") [go]({{char}} "{{x}}")';
        const { host } = stand({ names }).shown(source);
        expect(host.querySelector('i')?.title).toBe('<b>Ann</b> & Bo');
        expect(host.querySelector('img')?.alt).toBe('Bo');
        expect(host.querySelector('img')?.title).toBe('<b>Ann</b>');
        expect(host.querySelector('a')?.getAttribute('href')).toBe('Bo');
        expect(host.querySelector('a')?.title).toBe('{{x}}');
    });

    test('stay as written in what a model wrote', () => {
        const source = 'Mine {{user}} <i title="{{user}}">a</i>. Model {{user}} <i title="{{user}}">b</i>.';
        const written = html(source, { names: NAMES, voice: { generated: [[source.indexOf('Model'), null]] } });
        expect(written).toContain(`Mine ${mention('user', 'Ann')} <i title="Ann">a</i>`);
        expect(written).toContain('Model <span>{{user}}</span> <i title="{{user}}">b</i>');
        const joined = { names: NAMES, voice: { generated: [[4, 8] as const] } };
        expect(html('{{user}}', joined)).toBe('<p><span>{{user}}</span></p>');
        expect(html('{{user}}', { names: NAMES, voice: { reads: 'reasoning' } })).toBe('<p><span>{{user}}</span></p>');
    });

    test('are those of the text’s voice where it has its own, and of nobody while those aren’t known', () => {
        const { shown } = stand({ names: NAMES });
        const names = { values: { '{{user}}': 'Eve' }, about: {} };
        expect(shown('{{user}}', { names }).host.textContent).toBe('Eve');
        const scope = { speaker: null, persona: 'p', user: null };
        expect(shown('{{user}}', { scope }).host.textContent).toBe('user');
    });
});

describe('drawing again', () => {
    test('keeps what an addition leaves alone', () => {
        const { host, show } = stand().shown('first\n\nsec');
        const first = host.querySelector('p');
        show('first\n\nsecond');
        expect(host.querySelector('p')).toBe(first);
        expect(host.textContent).toBe('firstsecond');
    });

    test('happens only to texts that use what changed', () => {
        const { shown, change, pill } = stand({ names: NAMES });
        const plain = shown('nobody here');
        const named = shown('{{user}}');
        const [kept, before] = [plain, named].map(({ host }) => host.querySelector('p'));
        pill.mockClear();
        change({ names: { ...NAMES, '{{char}}': 'Cy' } });
        change({ media: false, autoplay: true });
        expect(named.host.querySelector('p')).toBe(before);
        expect(pill).not.toHaveBeenCalled();
        change({ names: { '{{user}}': 'Eve' } });
        expect(plain.host.querySelector('p')).toBe(kept);
        expect(named.host.textContent).toBe('Eve');
        expect(pill).toHaveBeenCalledTimes(1);
    });

    test('follows the settings of messages, in messages only', () => {
        const { shown, change } = stand();
        const [message, notes] = [shown('a <b>b</b>'), shown('a <b>b</b>', { reads: 'notes' })];
        const literal = shown('a <b>b</b>', { reads: 'literal' });
        const kept = notes.host.querySelector('b');
        expect(literal.host.querySelector('b')).toBeNull();
        change({ options: { encodeTags: true } });
        expect(message.host.textContent).toBe('a <b>b</b>');
        expect(notes.host.querySelector('b')).toBe(kept);
    });

    test('fades in what is added to a streamed text, if the user wants that', () => {
        const faded = (options: Shown, voice: Partial<TextVoice>) => {
            const { host, show } = stand(options).shown('It rains', voice);
            const parts = () => [...host.querySelectorAll('.text-fade-in')].map((each) => each.textContent).join('');
            const before = parts();
            show('It rains again');
            return [before, parts()];
        };
        expect(faded({}, { streamed: true })).toEqual(['', ' again']);
        expect(faded({}, {})).toEqual(['', '']);
        expect(faded({ fades: false }, { streamed: true })).toEqual(['', '']);
    });
});

describe('marks', () => {
    test('go over the elements of the text; the same ones again draw nothing', () => {
        const { host, reader, html } = stand().shown('a **bold** word');
        const mark = () => {
            reader.show('a **bold** word', [{ from: 4, to: 13 }], voiced({ reads: 'message' }));
        };
        mark();
        const drawn = host.querySelector('p');
        mark();
        expect(html()).toBe(
            '<p>a <strong><span class="match">bold</span></strong><span class="match"> wo</span>rd</p>',
        );
        expect(host.querySelector('p')).toBe(drawn);
    });
});

describe('words that set entries off', () => {
    const words = { from: 2, to: 9, reply: 'r', entries: [0, 3], isLatest: true };
    const mark = (text: string, more = '') =>
        `<span data-lore="0 3" data-lore-reply="r" tabindex="0" class="lore-mark trigger-mark${more}">${text}</span>`;

    test('are marked around a name in them, those of an earlier reply apart', () => {
        const { host, reader, html } = stand().shown('a lantern b', { triggers: [words] });
        expect(html()).toBe(`<p>a ${mark('lantern')} b</p>`);
        reader.show('a lantern b', [], voiced({ reads: 'message', triggers: [{ ...words, isLatest: false }] }));
        expect(html()).toBe(`<p>a ${mark('lantern', ' trigger-mark-earlier')} b</p>`);
        const entries = [{ from: 2, to: 9, entry: '7', world: '1', picture: null }];
        reader.show('a lantern b', [], voiced({ reads: 'message', triggers: [words], entries }));
        expect(host.querySelector('.lore-mark')?.querySelector('.chat-name')?.textContent).toBe('lantern');
        reader.show('a lantern b', [], voiced({ reads: 'message' }));
        expect(html()).toBe('<p>a lantern b</p>');
    });
});

describe('a press on a text', () => {
    /** `on`: the element pressed. `position`: undefined where nothing was told. */
    function pressed(
        source: string,
        on: string,
        { type = 'click', before }: { type?: string; before?: (event: Event) => void } = {},
    ) {
        const { host, reader } = stand({ names: NAMES }).shown(source);
        document.body.append(host);
        const target = host.querySelector(on)!;
        const node = target.firstChild ?? target;
        Object.assign(document, { caretPositionFromPoint: () => ({ offsetNode: node, offset: 0 }) });
        if (before !== undefined) target.addEventListener(type, before);
        let position: number | null | undefined;
        host.addEventListener(type, (event) => {
            position = reader.pressed(event as MouseEvent);
            event.preventDefault();
        });
        target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
        host.remove();
        Reflect.deleteProperty(document, 'caretPositionFromPoint');
        return position;
    }

    test('is at an offset in its source', () => {
        const source = 'Some *em* and {{user}} **strong** end.';
        expect(pressed(source, 'strong')).toBe(source.indexOf('strong'));
        expect(pressed(source, 'strong', { type: 'dblclick' })).toBe(source.indexOf('strong'));
        expect(pressed(source, '.macro-value')).toBe(source.indexOf('{{user}}'));
    });

    test('is none where something else dealt with it', () => {
        expect(pressed('**a**', 'strong', { before: (event) => event.preventDefault() })).toBeNull();
        for (const source of [
            '[**x**](u)',
            '<button><strong>x</strong></button>',
            '<details><summary><strong>x</strong></summary></details>',
        ])
            expect([source, pressed(source, 'strong')]).toEqual([source, null]);
        for (const source of ['<a><strong>x</strong></a>', '<details><summary>o</summary><strong>x</strong></details>'])
            expect([source, pressed(source, 'strong')]).not.toEqual([source, null]);
    });
});

describe('what a pill tells', () => {
    const person = (name: string): PersonAbout => ({ name, about: `**${name}** is *short*.`, picture: null });
    const told = (named: Parameters<ReturnType<typeof createPills>['describe']>[1]) => {
        const { drawing } = stand();
        const pills = createPills({ t, pictureOf: ({ url }) => url, about: drawing.plainly });
        const tooltip = document.createElement('div');
        pills.describe(tooltip, named);
        return tooltip;
    };

    test('of a person: their name and card, drawn', () => {
        const tooltip = told({
            name: 'user',
            source: '{{user}}',
            named: { value: 'Sam', people: [person('Sam')], isGroup: false },
        });
        expect(tooltip.textContent).toBe('Sam{{user}}Sam is short.Your current Persona username.');
        expect(tooltip.querySelector('strong')?.textContent).toBe('Sam');
    });

    test('of a group: a card each; of nobody: that it sends nothing', () => {
        const people = [person('Ann'), person('Bo')];
        const group = told({ name: 'group', source: '{{group}}', named: { value: 'Ann, Bo', people, isGroup: true } });
        expect(group.querySelectorAll('.macro-person-card')).toHaveLength(2);
        const none = told({ name: 'group', source: '{{group}}', named: { value: '', people: [], isGroup: false } });
        expect(none.textContent).toContain('Sends nothing');
    });
});
