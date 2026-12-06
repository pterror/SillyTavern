import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from 'bun:test';
import { Window } from 'happy-dom';
import { advanceTimersByTimeAsync } from './util/fake-timers.js';

const window = new Window({ url: 'http://localhost:8000/' });
globalThis.document = /** @type {any} */ (window.document);

/** @type {typeof import('../public/scripts/text-count.js')} */
let counting;
/** @type {typeof import('../public/scripts/text-counts.js')} */
let counts;
/** @type {typeof import('../public/scripts/text-count-key.js')} */
let keys;

beforeAll(async () => {
    counting = await import('../public/scripts/text-count.js');
    counts = await import('../public/scripts/text-counts.js');
    keys = await import('../public/scripts/text-count-key.js');
});

/** @type {(() => void)[]} */
const stops = [];
/** The tokenizer each test counts under */
let tokenizerKey = '';
let tokenizers = 0;
beforeEach(() => {
    tokenizerKey = `tokenizer ${++tokenizers}`;
    counts.countUnder(tokenizerKey);
});

afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    jest.useRealTimers();
});

const t = (/** @type {TemplateStringsArray} */ strings, /** @type {unknown[]} */ ...values) => strings.reduce((text, part, i) => text + part + (i < values.length ? String(values[i]) : ''), '');

/**
 * @param {import('../public/scripts/text-count.js').DraftCounting} [draft]
 */
function mount(draft) {
    const host = document.createElement('div');
    const count = counting.textCount(/** @type {any} */ (host), { t, ...(draft ? { draft } : {}) });
    stops.push(count.stop);
    const piece = /** @type {HTMLElement} */ (host.firstElementChild);
    return {
        count,
        shown: () => piece.querySelector('.token-count-value')?.textContent ?? '',
        drawn: () => piece.textContent,
        busy: () => piece.hasAttribute('aria-busy'),
    };
}

/**
 * The counts an answer carries, as the server's `TextCounts`
 * @param {Record<string, number>} byText
 * @param {unknown} [tokenizer]
 */
const answer = (byText, tokenizer = { id: 1 }, key = tokenizerKey) => ({
    counts: Object.fromEntries(Object.entries(byText).map(([text, count]) => [keys.textCountKey(text), count])),
    tokenizer,
    key,
});

describe('the count of a saved text', () => {
    test('shows the count an answer carried for the text shown, read or edited', () => {
        const s = mount();
        counts.takeTextCounts(answer({ 'A tall traveller.': 5 }));
        s.count.show('A tall traveller.');
        expect([s.shown(), s.busy()]).toEqual(['5t', false]);
    });

    test('keeps the last count, marked as not of the text, while the text typed since has none, until an answer carries it', () => {
        const s = mount();
        counts.takeTextCounts(answer({ 'Before.': 2 }));
        s.count.show('Before.');
        s.count.show('Before, then more typed.');
        expect([s.shown(), s.busy()]).toEqual(['2t', true]);
        counts.takeTextCounts(answer({ 'Before, then more typed.': 6 }));
        expect([s.shown(), s.busy()]).toEqual(['6t', false]);
    });

    test('takes a line break written as \\r\\n as the count of the text an editor holds', () => {
        const s = mount();
        counts.takeTextCounts(answer({ 'One\r\nTwo': 3 }));
        s.count.show('One\nTwo');
        expect([s.shown(), s.busy()]).toEqual(['3t', false]);
    });

    test('shows the count a view carries of the text it holds', () => {
        const s = mount();
        s.count.show('A stone lock.', { text: 'A stone lock.', count: 4, key: tokenizerKey });
        expect([s.shown(), s.busy()]).toEqual(['4t', false]);
        s.count.show('A stone lock. Typed.', { text: 'A stone lock.', count: 4, key: tokenizerKey });
        expect([s.shown(), s.busy()]).toEqual(['4t', true]);
    });

    test('counts an empty text as 0 with nothing to ask', () => {
        const s = mount();
        s.count.show('');
        expect([s.shown(), s.busy()]).toEqual(['0t', false]);
    });

    test('is never counted by a request of its own', () => {
        jest.useFakeTimers();
        const s = mount();
        s.count.show(`Typed and never saved ${Math.random()}`);
        jest.advanceTimersByTime(10_000);
        expect([s.shown(), s.busy()]).toEqual(['…', true]);
    });

    test('marks a count the tokenizer could only estimate', () => {
        const s = mount();
        counts.takeTextCounts(answer({ 'Estimated.': 3 }, { basis: 'unknown', messages: { unknownModel: 'Unknown model' } }));
        s.count.show('Estimated.');
        expect(s.drawn()).toBe('~3t');
    });
});

describe('a change of tokenizer', () => {
    test('shows no count of the tokenizer before, a view\'s nor an answer\'s, until its own come', () => {
        const answered = mount();
        const viewed = mount();
        counts.takeTextCounts(answer({ 'Counted before.': 7 }));
        answered.count.show('Counted before.');
        viewed.count.show('An entry.', { text: 'An entry.', count: 3, key: tokenizerKey });
        counts.countUnder('the next tokenizer');
        expect([answered.shown(), answered.busy()]).toEqual(['…', true]);
        viewed.count.show('An entry. Typed.', { text: 'An entry.', count: 3, key: tokenizerKey });
        expect([viewed.shown(), viewed.busy()]).toEqual(['…', true]);
        counts.takeTextCounts(answer({ 'Counted before.': 9, 'An entry. Typed.': 5 }, { id: 2 }, 'the next tokenizer'));
        expect([answered.shown(), answered.busy()]).toEqual(['9t', false]);
        expect([viewed.shown(), viewed.busy()]).toEqual(['5t', false]);
    });

    test('shows a count answered under the tokenizer before only while it is the one chosen, whichever answer comes last', () => {
        const s = mount();
        const before = tokenizerKey;
        s.count.show('A persona.');
        counts.countUnder('the next tokenizer');
        counts.takeTextCounts(answer({ 'A persona.': 6 }, { id: 2 }, 'the next tokenizer'));
        counts.takeTextCounts(answer({ 'A persona.': 4 }, { id: 1 }, before));
        expect([s.shown(), s.busy()]).toEqual(['6t', false]);
        counts.countUnder(before);
        expect([s.shown(), s.busy()]).toEqual(['4t', false]);
    });

    test('recounts the texts shown now, drafts among them, but not one another answer counts then', () => {
        const draft = mount({ after: 400, count: async () => ({ count: 1, tokenizer: null, key: tokenizerKey }) });
        const saved = mount();
        const card = counting.textCount(/** @type {any} */ (document.createElement('div')), { t, recounted: false });
        stops.push(card.stop);
        draft.count.show('Typed, not sent.');
        saved.count.show('A persona.');
        card.show('A card field.');
        expect(counts.shownTexts()).toEqual(expect.arrayContaining(['Typed, not sent.', 'A persona.']));
        expect(counts.shownTexts()).not.toContain('A card field.');
        saved.count.stop();
        expect(counts.shownTexts()).not.toContain('A persona.');
    });
});

describe('the count of a draft no request saves', () => {
    test('asks the server once typing pauses, for the text as typed then', async () => {
        jest.useFakeTimers();
        /** @type {string[]} */
        const asked = [];
        const s = mount({ after: 400, count: async (text) => (asked.push(text), { count: text.length, tokenizer: null, key: tokenizerKey }) });
        const draft = `A draft ${Math.random()}`;
        s.count.show(draft.slice(0, 5));
        jest.advanceTimersByTime(200);
        s.count.show(draft);
        expect(asked).toEqual([]);
        await advanceTimersByTimeAsync(400);
        expect(asked).toEqual([draft]);
        expect([s.shown(), s.busy()]).toEqual([`${draft.length}t`, false]);
    });

    test('asks nothing for a draft emptied before typing paused, as when it is sent', async () => {
        jest.useFakeTimers();
        /** @type {string[]} */
        const asked = [];
        const s = mount({ after: 400, count: async (text) => (asked.push(text), { count: 1, tokenizer: null, key: tokenizerKey }) });
        s.count.show(`Sent at once ${Math.random()}`);
        jest.advanceTimersByTime(100);
        s.count.show('');
        await advanceTimersByTimeAsync(1000);
        expect(asked).toEqual([]);
        expect([s.shown(), s.busy()]).toEqual(['0t', false]);
    });

    test('asks nothing for a draft whose count an answer already carried', async () => {
        jest.useFakeTimers();
        /** @type {string[]} */
        const asked = [];
        const s = mount({ after: 400, count: async (text) => (asked.push(text), { count: 1, tokenizer: null, key: tokenizerKey }) });
        counts.takeTextCounts(answer({ 'Known draft.': 3 }));
        s.count.show('Known draft.');
        s.count.show('');
        await advanceTimersByTimeAsync(1000);
        expect(asked).toEqual([]);
    });
});
