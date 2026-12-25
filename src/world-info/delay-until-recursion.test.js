import assert from 'node:assert/strict';
import { activate as activateWorldInfoEntries } from './test-globals.js';

const countTokens = async (text) => Math.ceil(text.length / 4);

{
    const entries = [{ id: '1', key: ['gold'], delayUntilRecursion: true, content: 'Gold treasure.' }];
    const { activatedEntries } = await activateWorldInfoEntries(entries, ['looking for gold'], {
        maxContext: 4000, budgetPercent: 100, depth: 1, countTokens,
    });
    assert.equal(activatedEntries.length, 0, 'delayUntilRecursion entry is suppressed on every non-RECURSION pass, and no RECURSION pass ever happens here');
}

const lifecycleEntries = () => [
    { id: 'trigger', key: ['dragon'], content: 'Dragon lore.' },
    { id: 'levelone', key: ['gold'], delayUntilRecursion: true, content: 'Gold.', preventRecursion: true },
    { id: 'leveltwo', key: ['shiny'], delayUntilRecursion: 2, content: 'Shiny.', preventRecursion: true },
];
const lifecycleChat = ['a dragon appears, there is gold and something shiny too'];

{
    const { activatedEntries } = await activateWorldInfoEntries(lifecycleEntries(), lifecycleChat, {
        maxContext: 4000, budgetPercent: 100, depth: 1, countTokens,
    });
    const ids = activatedEntries.map(e => e.id).sort();
    assert.deepEqual(ids, ['levelone', 'leveltwo', 'trigger'], 'given enough passes, the trigger and both delay levels all activate');
}

{
    const { activatedEntries } = await activateWorldInfoEntries(lifecycleEntries(), lifecycleChat, {
        maxContext: 4000, budgetPercent: 100, depth: 1, countTokens, maxRecursionStepsSetting: 2,
    });
    const ids = activatedEntries.map(e => e.id).sort();
    assert.deepEqual(ids, ['levelone', 'trigger'], 'cutting the scan short before the forced third pass leaves the level-2 entry unactivated');
}

{
    const entries = [
        { id: 'levelone', key: ['gold'], delayUntilRecursion: 1, content: 'Gold.' },
        { id: 'leveltwo', key: ['silver'], delayUntilRecursion: 2, content: 'Silver.' },
    ];
    const { activatedEntries } = await activateWorldInfoEntries(entries, ['there is gold and silver here'], {
        maxContext: 4000, budgetPercent: 100, depth: 1, countTokens, recursive: false,
    });
    const ids = activatedEntries.map(e => e.id).sort();
    assert.deepEqual(ids, ['levelone', 'leveltwo'], 'delay-continuation forces a RECURSION pass even with recursive:false, unlocking both entries at once');
}

console.log('delay-until-recursion.test.js: all assertions passed');
