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
/** Tokenizer key passed to countUnder; unique per test */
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
 * Builds a server `TextCounts` answer for takeTextCounts
 * @param {Record<string, number>} byText
 * @param {unknown} [tokenizer]
 */
const answer = (byText, tokenizer = { id: 1 }, key = tokenizerKey) => ({
    counts: Object.fromEntries(Object.entries(byText).map(([text, count]) => [keys.textCountKey(text), count])),
    tokenizer,
    key,
});

describe('textCount: saved text', () => {
    test('shows the count from takeTextCounts for the shown text', () => {
        const s = mount();
        counts.takeTextCounts(answer({ 'A tall traveller.': 5 }));
        s.count.show('A tall traveller.');
        expect([s.shown(), s.busy()]).toEqual(['5t', false]);
    });

    test('keeps the last count with aria-busy while the edited text has no count', () => {
        const s = mount();
        counts.takeTextCounts(answer({ 'Before.': 2 }));
        s.count.show('Before.');
        s.count.show('Before, then more typed.');
        expect([s.shown(), s.busy()]).toEqual(['2t', true]);
        counts.takeTextCounts(answer({ 'Before, then more typed.': 6 }));
        expect([s.shown(), s.busy()]).toEqual(['6t', false]);
    });

    test('matches a \\r\\n count to the \\n text an editor holds', () => {
        const s = mount();
        counts.takeTextCounts(answer({ 'One\r\nTwo': 3 }));
        s.count.show('One\nTwo');
        expect([s.shown(), s.busy()]).toEqual(['3t', false]);
    });

    test('shows the count a view passes to show()', () => {
        const s = mount();
        s.count.show('A stone lock.', { text: 'A stone lock.', count: 4, key: tokenizerKey });
        expect([s.shown(), s.busy()]).toEqual(['4t', false]);
        s.count.show('A stone lock. Typed.', { text: 'A stone lock.', count: 4, key: tokenizerKey });
        expect([s.shown(), s.busy()]).toEqual(['4t', true]);
    });

    test('shows 0t for empty text', () => {
        const s = mount();
        s.count.show('');
        expect([s.shown(), s.busy()]).toEqual(['0t', false]);
    });

    test('sends no count request of its own', () => {
        jest.useFakeTimers();
        const s = mount();
        s.count.show(`Typed and never saved ${Math.random()}`);
        jest.advanceTimersByTime(10_000);
        expect([s.shown(), s.busy()]).toEqual(['…', true]);
    });

    test('prefixes ~ to an estimated count', () => {
        const s = mount();
        counts.takeTextCounts(answer({ 'Estimated.': 3 }, { basis: 'unknown', messages: { unknownModel: 'Unknown model' } }));
        s.count.show('Estimated.');
        expect(s.drawn()).toBe('~3t');
    });
});

describe('textCount: countUnder', () => {
    test('hides counts from the previous tokenizer key until new counts arrive', () => {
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

    test('shows only counts under the current key, regardless of answer order', () => {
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

    test('shownTexts lists shown texts, drafts included, except recounted: false', () => {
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

describe('textCount: draft', () => {
    test('calls draft.count with the latest text after the pause', async () => {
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

    test('skips draft.count for text emptied before the pause', async () => {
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

    test('skips draft.count for text takeTextCounts already counted', async () => {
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
