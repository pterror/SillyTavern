import { afterAll, expect, test } from 'bun:test';

import { chatLibrary, says } from './chat-test-library.js';
import { timedEffectChange, timedEffectChanges, timedEffectsAt } from './chat-timed-effects.js';
import { timedKey } from './held.js';
import { noTimedEffects, timedEffect } from './world-info/timed-effects.js';

const { lib, store, chats, character, chat, close } = await chatLibrary('timed-effects-');
afterAll(close);

const actor = { user: 'tester', session: 'tab' };
await lib.books.create('Timed', { entries: { 0: { uid: 0, key: ['tower'], content: 'The tower.', sticky: 3 } } });
const { id: book } = /** @type {{ id: bigint }} */ (await lib.books.find('Timed'));
const [{ entity: { id: entry } }] = await lib.books.listed(book);

test('a point holds the effects written at it and above it', async () => {
    const { t, id, send } = await chat([await character('Wren')], text => says('nobody', 'Wren', text), actor);
    await send(null, ['one', 'two', 'other']);
    const hold = async (/** @type {string} */ at, /** @type {import('./chat-timed-effects.js').HeldChange[]} */ changes) => chats.hold({
        tree: t, at: id[at], actor,
        set: Object.fromEntries(changes.flatMap(({ key, value }) => (value === null ? [] : [[key, JSON.parse(value)]]))),
        unset: changes.flatMap(({ key, value }) => (value === null ? [key] : [])),
    });
    const at = async (/** @type {string} */ text) => timedEffectsAt(store, { tree: t, at: (await chats.messageIds([id[text]]))[0] ?? null });

    const first = { sticky: new Map([[String(entry), timedEffect(1, 3)]]), cooldown: new Map([['99', timedEffect(1, 2, true)]]) };
    await hold('one', timedEffectChanges(noTimedEffects(), first));
    const second = { sticky: new Map(), cooldown: new Map([['99', timedEffect(1, 2, true)], [String(entry), timedEffect(2, 5)]]) };
    const changes = timedEffectChanges(first, second);
    expect(changes).toEqual([{ key: timedKey('sticky', entry), value: null }, { key: timedKey('cooldown', entry), value: '{"start":2,"end":7,"protected":false}' }]);
    await hold('two', changes);

    expect(await at('one')).toEqual(first);
    expect(await at('two')).toEqual(second);
    expect(await at('other')).toEqual(second);
    expect(timedEffectChanges(second, await at('two'))).toEqual([]);
});

test('the user starts only effects the entry has, and ends any', async () => {
    const key = timedKey('sticky', entry);
    expect(await timedEffectChange(lib, { entry, effect: 'sticky', active: true, start: 2 })).toEqual({ key, value: '{"start":2,"end":5,"protected":false}' });
    expect(await timedEffectChange(lib, { entry, effect: 'sticky', active: false, start: 2 })).toEqual({ key, value: null });
    expect(await timedEffectChange(lib, { entry, effect: 'cooldown', active: true, start: 2 })).toBeNull();
    expect(await timedEffectChange(lib, { entry: book, effect: 'sticky', active: true, start: 2 })).toBeNull();
});
