import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { testTmpdir } from '../tests/util/temp-run-root.js';
import { testEngines } from '../tests/util/test-engines.js';

const { LibraryEngine } = await import('./library-engine.js');

const root = fs.mkdtempSync(path.join(testTmpdir(), 'folder-members-test-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const card = name => JSON.stringify({ name, description: '', personality: '', scenario: '', first_mes: 'Hello.', mes_example: '', spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: '', personality: '', scenario: '', first_mes: 'Hello.', mes_example: '', creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: [], tags: [], creator: '', character_version: '', extensions: {} } });

for (const [kind, engine] of Object.entries(testEngines())) {
    test(`${kind}: folder members are the folder's first characters in the list's sort, read at once`, async () => {
        const store = await engine.Store.open(path.join(root, kind));
        const lib = new LibraryEngine(store, await store.libraryNextId());
        // These sort before every member of `late`, as do its groups, so a walk that gave up early would find none.
        for (let i = 0; i < 30; i++) await lib.writeCard({}, `a${i}.png`, card(`A${String(i).padStart(2, '0')}`));
        for (const name of ['Zed', 'Yan', 'Xia', 'Wu', 'Vic']) await lib.writeCard({}, `${name}.png`, card(name));
        for (const id of ['late', 'early', 'merged', 'empty']) await lib.tags.create({ id, name: id, folder_type: 'CLOSED' });
        for (const name of ['Zed', 'Yan', 'Xia', 'Wu', 'Vic']) await lib.tags.assign(`${name}.png`, 'late');
        for (const i of [3, 1, 2]) await lib.tags.assign(`a${i}.png`, 'early');
        await lib.tags.delete('merged', 'early');
        for (let i = 0; i < 8; i++) {
            await lib.writeGroup({ id: `g${i}`, name: `B${i}`, members: [] });
            await lib.tags.assign(`g${i}`, 'late');
        }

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
        assert.deepEqual(rows.map(r => r.members), [
            ['Vic.png', 'Wu.png', 'Xia.png', 'Yan.png'],
            ['a1.png', 'a2.png', 'a3.png'],
            ['a1.png', 'a2.png', 'a3.png'],
            [],
            [],
        ]);
        assert.deepEqual(Object.keys(rows[0].member_thumbnails), rows[0].members);

        const desc = [{ id: 'late', name: 'late' }];
        await lib.withFolderMembers(desc, { sortField: 'name', sortOrder: 'desc' });
        assert.deepEqual(desc[0].members, ['Zed.png', 'Yan.png', 'Xia.png', 'Wu.png']);
        await store.close();
    });
}
