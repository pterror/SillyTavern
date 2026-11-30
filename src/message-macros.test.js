import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

/** @type {{ owner: any, macros: string[] }[]} */
const scopeRequests = [];
mock.module('./endpoints/macros.js', {
    namedExports: {
        macroValuesIn: async (/** @type {any} */ _directories, /** @type {any} */ owner, /** @type {string[]} */ macros) => {
            scopeRequests.push({ owner, macros });
            return {
                values: macros.map(source => `${source}@${owner.name2 ?? 'card'}`),
                about: macros.includes('{{user}}') ? { user: `about@${owner.name2 ?? 'card'}` } : {},
            };
        },
    },
});

const { sentMacroValues } = await import('./message-macros.js');

const owner = { avatar: 'a.png', groupId: null };

test('resolves the name macros of sent texts once per speaker', async () => {
    scopeRequests.length = 0;
    const messages = [
        { name: 'You', is_user: true, mes: 'Hi {{char}}', extra: {} },
        { name: 'Ann', is_user: false, mes: 'Hello {{user}} {{random::a::b}}', extra: { reasoning: 'Think of {{user}}' } },
        { name: 'Ann', is_user: false, mes: 'And {{ Char }}', extra: {} },
    ];
    const scopeValues = await sentMacroValues(/** @type {any} */ ({}), owner, { messages });
    assert.deepEqual(scopeValues, [
        { speaker: null, values: { '{{char}}': '{{char}}@card' } },
        { speaker: 'Ann', values: { '{{user}}': '{{user}}@Ann', '{{ Char }}': '{{ Char }}@Ann' }, about: { user: 'about@Ann' } },
    ]);
    assert.deepEqual(scopeRequests.map(each => each.owner.name2), [null, 'Ann']);
    assert.equal(messages.some(message => 'macro_values' in message.extra), false);
});

test('requests nothing for texts without name macros', async () => {
    scopeRequests.length = 0;
    assert.equal(await sentMacroValues(/** @type {any} */ ({}), owner, { messages: [{ name: 'Ann', mes: 'plain {{time}}', extra: {} }], swipes: [{ name: 'Ann', mes: 'also plain' }] }), undefined);
    assert.equal(scopeRequests.length, 0);
});

test('resolves the name macros of swipes for their own speaker', async () => {
    const swipes = [{ name: 'Cy', is_user: false, mes: 'at {{char}}', extra: {} }, { name: 'Bo', is_user: false, mes: '{{char}}', extra: {} }];
    const messages = [{ name: 'Ann', is_user: false, mes: 'x', extra: {} }];
    assert.deepEqual(await sentMacroValues(/** @type {any} */ ({}), owner, { messages, swipes }), [
        { speaker: 'Cy', values: { '{{char}}': '{{char}}@Cy' } },
        { speaker: 'Bo', values: { '{{char}}': '{{char}}@Bo' } },
    ]);
});
