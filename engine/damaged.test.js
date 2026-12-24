import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { damageText, damageable, dropRepairData } from '../tests/util/damage.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';
import { testEngine } from '../tests/util/test-engines.js';
import { DamagedItem } from './damaged.js';

const tmp = fs.mkdtempSync(path.join(testTmpdir(), 'st-engine-damaged-test-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const long = (/** @type {string} */ name) => `${name} ${'x'.repeat(12_000)}`;

const engine = testEngine();

test('a batch gives its other items beside a damaged one, whose values throw', async () => {
    const dir = path.join(tmp, 'batch');
    const store = await engine.Store.open(dir);
    await store.commit([
        { kind: 'keyMap', user: 1n, key: Buffer.from('user') },
        { kind: 'entityCreate', entity: 20n, type: 1, key: 'chat', added: 0 },
        { kind: 'entityCreate', entity: 10n, type: 3, key: 'lore', added: 0 },
        { kind: 'jsonValue', entity: 10n, field: 41, json: '' },
    ]);
    /** @type {bigint[]} */
    const damaged = [];
    for (const id of [1n, 2n, 3n]) {
        const positions = await store.commit([
            { kind: 'entityCreate', entity: id, type: 0, key: `card-${id}`, added: 0 },
            { kind: 'textValue', entity: id, field: 1, text: long(`card ${id}`) },
            { kind: 'messageAppend', id, owner: 20n, speaker: 1n, time: 0, text: long(`message ${id}`), flags: 0, user: 1n, ...(id === 1n ? {} : { parent: id - 1n }) },
            { kind: 'entityCreate', entity: 10n + id, type: 4, key: String(10n + id), added: 0 },
            { kind: 'histSet', entity: 20n + id, field: '\x01place', value: JSON.stringify({ entry: String(10n + id), position: Number(id) }), json: true, id, time: 0 },
            { kind: 'textValue', entity: 10n + id, field: 'content', text: long(`entry ${id}`) },
            { kind: 'entityCreate', entity: 20n + id, type: 5, key: `10:${id}`, added: 0 },
        ]);
        if (id === 2n) damaged.push(positions[1], positions[2], positions[5]);
    }
    const file = fs.readdirSync(dir).find(f => f.startsWith('log-')) ?? '';
    dropRepairData(dir);
    const bytes = fs.readFileSync(path.join(dir, file));
    for (const position of damaged) bytes[Number(position) + 6000] ^= 1;
    fs.writeFileSync(path.join(dir, file), bytes);
    engine.forgetRecords();

    const only = { fields: [1], lists: [] };
    const cards = {
        whole: await store.libraryEntities([1n, 2n, 3n]),
        only: await store.libraryEntities([1n, 2n, 3n], only),
    };
    for (const [how, [first, second, third]] of Object.entries(cards)) {
        assert.equal(first.values[0].text, long('card 1'), how);
        assert.equal(third.values[0].text, long('card 3'), how);
        assert.equal(second.id, 2n);
        assert.equal(second.damaged.file, file);
        assert.ok(second.damaged.offset > 0);
        const thrown = new RegExp(`Item 2 can't be read: record log file ${file} is damaged at byte ${second.damaged.offset}`);
        assert.throws(() => second.values, thrown);
        assert.throws(() => ({ ...second }), thrown);
        assert.throws(() => JSON.stringify(second), thrown);
        assert.equal(await second, second);
    }

    const [first, second, third] = await store.chatQuery('messages', { ids: [1n, 2n, 3n] });
    assert.deepEqual([first, third].map(m => m.texts[0].text), [long('message 1'), long('message 3')]);
    assert.equal(second.id, 2n);
    assert.throws(() => second.texts, e => e instanceof DamagedItem && e.kind === 'message' && e.id === 2n);
    assert.deepEqual([second.owner, second.parent, second.replies], [20n, 1n, 1]);
    assert.deepEqual(await store.chatQuery('path', { tree: 20n, at: 2n }), [1n, 2n]);

    const book = store.worldBookSync('lore');
    assert.deepEqual(book.entries.map((/** @type {any} */ e) => [e.place, e.entry, e.position]), [[21n, 11n, 1], [22n, 12n, 2], [23n, 13n, 3]]);
    assert.equal(book.entries[2].entity.values[0].text, long('entry 3'));
    assert.throws(() => book.entries[1].entity.values, (/** @type {unknown} */ e) => e instanceof DamagedItem && e.kind === 'entity' && e.id === 12n);

    await assert.rejects(store.read(damaged[0]), new RegExp(`${file} is damaged at byte`));
    const [found, ...others] = store.stats().damagedLogFiles;
    assert.deepEqual(others, []);
    assert.equal(found.file, file);
    assert.equal(found.atLeast, false);
    assert.equal(found.offsets.length, 3);
    await store.close();
});

test('a damaged text is repaired and the repair reported', async () => {
    const root = path.join(tmp, 'repaired');
    const dir = path.join(root, 'store');
    const store = await engine.Store.open(dir);
    const [, position] = await store.commit([
        { kind: 'entityCreate', entity: 1n, type: 0, key: 'card', added: 0 },
        { kind: 'textValue', entity: 1n, field: 1, text: damageable('ada') },
    ]);
    await store.close();
    const file = fs.readdirSync(dir).find(f => f.startsWith('log-')) ?? '';
    const before = fs.readFileSync(path.join(dir, file));
    const at = before.indexOf('<ada>') + 1;
    assert.equal(damageText({ root }, 'ada', { repairable: true }), 1);

    const again = await engine.Store.open(dir);
    assert.equal((await again.read(position)).text, damageable('ada'));
    const { damagedLogFiles, repairedLogFiles } = again.stats();
    assert.deepEqual(damagedLogFiles, []);
    assert.deepEqual(repairedLogFiles, [{ file, blocks: 1, offsets: [at - at % 4096], written: true }]);
    await again.close();
    assert.deepEqual(fs.readFileSync(path.join(dir, file)), before);
});

test('a damaged run is repaired and the repair reported', async () => {
    const dir = path.join(tmp, 'run');
    const runs = path.join(dir, 'runs');
    const store = await engine.Store.open(dir);
    await store.commit([
        { kind: 'entityCreate', entity: 1n, type: 0, key: 'card', added: 0 },
        { kind: 'textValue', entity: 1n, field: 1, text: 'ada' },
    ]);
    await store.close();
    const file = fs.readdirSync(runs).find(f => f.endsWith('.run')) ?? '';
    const before = fs.readFileSync(path.join(runs, file));
    fs.writeFileSync(path.join(runs, file), before.subarray(0, -30));

    const again = await engine.Store.open(dir);
    assert.equal((await again.libraryEntities([1n]))[0].values[0].text, 'ada');
    const { damagedRunFiles, repairedRunFiles } = again.stats();
    assert.deepEqual(damagedRunFiles, []);
    assert.equal(repairedRunFiles.length, 1);
    assert.deepEqual([repairedRunFiles[0].file, repairedRunFiles[0].written], [file, true]);
    await again.close();
    assert.deepEqual(fs.readFileSync(path.join(runs, file)), before);
});
