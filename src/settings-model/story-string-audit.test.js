import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { testTmpdir } from '../../tests/util/temp-run-root.js';

const { setStoreEngine, closeUserStores, userStore } = await import('../user-stores.js');
const { loadEngine } = await import('../../engine/load.js');
const { convertStoredStoryStrings } = await import('./story-string-store.js');
const { findStoryStringConversions } = await import('./story-string-audit.js');
const { legacyStoryStringUser } = await import('../../tests/util/legacy-story-strings.js');
const { TYPE } = await import('../library-codes.js');

const SCRIPT = path.join(import.meta.dirname, '../../scripts/find-story-string-conversions.mjs');
setStoreEngine(() => loadEngine().binding);
const dataRoot = fs.mkdtempSync(path.join(testTmpdir(), 'story-string-audit-test-'));
after(async () => {
    await closeUserStores();
    fs.rmSync(dataRoot, { recursive: true, force: true });
});

test('finds the conversions made with no user or session, with what a revert goes back to', async () => {
    const directories = await legacyStoryStringUser(dataRoot, 'audited');
    const { lib } = await userStore(directories);
    /** @type {Record<string, bigint>} */
    const before = {};
    for (const [where, type, key, field] of /** @type {const} */ ([
        ['template', TYPE.template, 'context:Legacy', 'story_string'],
        ['user', TYPE.user, 'audited', 'o:template.context/story_string'],
        ['character', TYPE.character, 'x.png', 'stmt:settings'],
    ])) {
        const [id] = await lib.ids(type, [key]);
        const { changes } = await lib.store.worldQuery('history', { entity: id, field, limit: 1 });
        assert.equal(changes.length, 1, `the history of a ${where} entity's field reads`);
        before[where] = changes[0].id;
    }
    await convertStoredStoryStrings(lib, 'audited', { write: true });
    await closeUserStores();

    const store = await loadEngine().binding.Store.openReadOnly(path.join(directories.root, 'store'));
    let found;
    try {
        found = await findStoryStringConversions(store);
    } finally {
        await store.close();
    }
    assert.deepEqual(found.map(f => [f.where, f.field, f.revertTo, f.warnings]), [
        ['context:Legacy', 'story_string', before.template, ['context:Legacy: the story string\'s {{#unless x}}y{{/unless}} couldn\'t be converted into the prompt list; left out']],
        ['user', 'o:template.context/story_string', before.user, []],
        ['character x.png', 'stmt:settings', before.character, ['character x.png: the story string\'s {{group}} couldn\'t be converted into the prompt list; left out']],
    ]);
    assert.ok(found.every(f => f.change > (f.revertTo ?? 0n)));

    const output = execFileSync(process.execPath, [SCRIPT, '--data-root', dataRoot], { encoding: 'utf8' });
    const time = (/** @type {number} */ index) => new Date(found[index].time).toISOString();
    assert.equal(output, [
        'audited: 3 conversions found',
        `  context:Legacy, field "story_string": change ${found[0].change} at ${time(0)}`,
        `    revert to: change ${before.template}`,
        '    converted again: context:Legacy: the story string\'s {{#unless x}}y{{/unless}} couldn\'t be converted into the prompt list; left out',
        `  user, field "o:template.context/story_string": change ${found[1].change} at ${time(1)}`,
        `    revert to: change ${before.user}`,
        '    converted again: whole',
        `  character x.png, field "stmt:settings": change ${found[2].change} at ${time(2)}`,
        `    revert to: change ${before.character}`,
        '    converted again: character x.png: the story string\'s {{group}} couldn\'t be converted into the prompt list; left out',
        '',
    ].join('\n'));
});
