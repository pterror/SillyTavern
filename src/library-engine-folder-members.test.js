import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { testTmpdir } from '../tests/util/temp-run-root.js';
import { testEngine } from '../tests/util/test-engines.js';

const { LibraryEngine } = await import('./library-engine.js');

const root = fs.mkdtempSync(path.join(testTmpdir(), 'folder-members-test-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const card = name => JSON.stringify({ name, description: '', personality: '', scenario: '', first_mes: 'Hello.', mes_example: '', spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: '', personality: '', scenario: '', first_mes: 'Hello.', mes_example: '', creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: [], tags: [], creator: '', character_version: '', extensions: {} } });

const engine = testEngine();

test('folder members are the folder\'s first characters in the list\'s sort, read at once', async () => {
    const store = await engine.Store.open(path.join(root, 'store'));
    const lib = new LibraryEngine(store, await store.libraryNextId());
    /** @type {Map<string, bigint>} */
    const ids = new Map();
    const write = async (/** @type {string} */ avatar, /** @type {string} */ json) => ids.set(avatar, (await lib.writeCard({ avatar }, json)).id);
    // These sort before every member of `late`, so a walk that gave up early would find none.
    for (let i = 0; i < 30; i++) await write(`a${i}.png`, card(`A${String(i).padStart(2, '0')}`));
    for (const name of ['Zed', 'Yan', 'Xia', 'Wu', 'Vic']) await write(`${name}.png`, card(name));
    for (const id of ['late', 'early', 'merged', 'empty']) await lib.tags.create({ id, name: id, folder_type: 'CLOSED' });
    for (const name of ['Zed', 'Yan', 'Xia', 'Wu', 'Vic']) await lib.tags.assign(ids.get(`${name}.png`), 'late');
    for (const i of [3, 1, 2]) await lib.tags.assign(ids.get(`a${i}.png`), 'early');
    await lib.tags.delete('merged', 'early');

    let reads = 0;
    lib.store = new Proxy(store, {
        get(target, key) {
            const value = Reflect.get(target, key);
            if (key === 'libraryPage' || key === 'libraryPages') reads++;
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
    const rows = ['late', 'early', 'merged', 'empty', 'nothing'].map(id => ({ id, name: id }));
    await lib.withFolderMembers(rows, { sortField: 'name', sortOrder: 'asc' });
    assert.equal(reads, 1);
    assert.deepEqual(rows.map(r => r.members.map(m => m.avatar)), [
        ['Vic.png', 'Wu.png', 'Xia.png', 'Yan.png'],
        ['a1.png', 'a2.png', 'a3.png'],
        ['a1.png', 'a2.png', 'a3.png'],
        [],
        [],
    ]);
    assert.deepEqual(rows[0].members.map(m => m.id), rows[0].members.map(m => String(ids.get(m.avatar))));

    assert.deepEqual(rows.map(r => r.count), [5, 3, 3, 0, 0]);

    const desc = [{ id: 'late', name: 'late' }];
    await lib.withFolderMembers(desc, { sortField: 'name', sortOrder: 'desc' });
    assert.deepEqual(desc[0].members.map(m => m.avatar), ['Zed.png', 'Yan.png', 'Xia.png', 'Wu.png']);
    await store.close();
});
