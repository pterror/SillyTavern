import { expect, test } from 'bun:test';
import { getStringHash } from './hash-utils.js';
import { triggersBy, triggersIn } from './message-triggers.js';

const TEXT = 'She lit the old lantern by the harbour.';
const at = (/** @type {string} */ word) => [TEXT.indexOf(word), TEXT.indexOf(word) + word.length];

/**
 * @param {string} id
 * @param {string[][]} entries the words that set each off
 * @param {Record<string, any>} [more]
 */
const reply = (id, entries, more = {}) => ({
    node_id: id, is_user: false, is_system: false,
    extra: { activations: { entries: entries.map(words => ({ keys: [{ in: [{ node: 'm', of: getStringHash(TEXT), spans: words.map(at) }] }] })), cut: [] } },
    ...more,
});

/**
 * @param {Record<string, any>[]} messages
 * @param {string} [text]
 */
const words = (messages, text = TEXT) => triggersIn(text, triggersBy(messages).get('m') ?? [])
    .map(({ from, to, reply: by, entries }) => [text.slice(from, to), by, ...entries]);

test('words are parted where the entries they set off differ', () => {
    expect(words([reply('a', [['old lantern'], ['lantern', 'harbour']])])).toEqual([['old ', 'a', 0], ['lantern', 'a', 0, 1], ['harbour', 'a', 1]]);
});

test('a word belongs to the latest reply, and the rest of a longer one to the reply before', () => {
    expect(words([reply('a', [['old lantern', 'harbour']]), reply('b', [['lantern']])])).toEqual([['old ', 'a', 0], ['lantern', 'b', 0], ['harbour', 'a', 0]]);
    expect(words([reply('a', [['lantern']]), reply('b', [['old lantern']])])).toEqual([['old lantern', 'b', 0]]);
});

test('nothing is found in a text changed since, or by a message that is hidden or the user\'s', () => {
    expect(words([reply('a', [['harbour']])], `${TEXT} So.`)).toEqual([]);
    expect(words([reply('a', [['harbour']], { is_system: true }), reply('b', [['harbour']], { is_user: true })])).toEqual([]);
});
