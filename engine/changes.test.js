import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { loadEngine } from './load.js';
import { Conflict, changing } from './changes.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';

const tmp = fs.mkdtempSync(path.join(testTmpdir(), 'st-engine-changes-test-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/**
 * @param {string} before
 * @param {string} after
 */
function splice(before, after) {
    let head = 0;
    while (head < before.length && head < after.length && before[head] === after[head]) head++;
    let tail = 0;
    while (tail < before.length - head && tail < after.length - head && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
    return { offset: Buffer.byteLength(before.slice(0, head)), removed: Buffer.byteLength(before.slice(head, before.length - tail)), text: after.slice(head, after.length - tail) };
}

let n = 0;
for (const [kind, engine] of Object.entries({ native: loadEngine().binding, wasm: loadEngine({ platform: null }).binding })) {
    const open = async () => {
        const store = await engine.Store.open(path.join(tmp, `s${n++}`));
        await store.commit([
            { kind: 'entityCreate', entity: 1n, type: 1, key: 'a.png', added: 0 },
            { kind: 'textValue', entity: 1n, field: 'ext/json', text: '{"a":1}' },
        ]);
        return store;
    };
    /**
     * @param {any} store
     * @param {string} key
     * @param {() => Promise<void>} [between] what happens between its read and its commit
     */
    const adding = (store, key, between = async () => {}) => async () => {
        const [before, basis] = [await store.text(1n, 'ext/json'), await store.version(1n)];
        const after = JSON.stringify({ ...JSON.parse(before), [key]: 1 });
        await between();
        await store.commit([{ kind: 'textEdit', entity: 1n, field: 'ext/json', ...splice(before, after), basis }]);
    };

    test(`${kind}: a commit computed from a version since changed is a conflict and writes nothing`, async () => {
        const store = await open();
        const read = { text: await store.text(1n, 'ext/json'), version: await store.version(1n) };
        await store.commit([{ kind: 'textEdit', entity: 1n, field: 'ext/json', ...splice(read.text, '{"a":1,"b":1}'), basis: read.version }]);
        const end = store.durableEnd();
        await assert.rejects(
            store.commit([{ kind: 'textEdit', entity: 1n, field: 'ext/json', ...splice(read.text, '{"a":1,"c":1}'), basis: read.version }]),
            error => error instanceof Conflict && error.basis === read.version,
        );
        assert.equal(store.durableEnd(), end);
        assert.equal(await store.text(1n, 'ext/json'), '{"a":1,"b":1}');
        await assert.rejects(store.commit([{ kind: 'textEdit', entity: 1n, field: 'ext/json', ...splice('{"a":1,"b":1}', '{}') }]), /names no basis/);
        await store.close();
    });

    test(`${kind}: two changes from one old read both land, the later computed again`, async () => {
        const store = await open();
        /** @type {() => void} */
        let read = () => {};
        const hasRead = new Promise(resolve => { read = () => resolve(undefined); });
        let runs = 0;
        const later = changing(async () => {
            runs++;
            await adding(store, 'c', async () => {
                read();
                await first;
            })();
        });
        const first = hasRead.then(() => changing(adding(store, 'b')));
        await Promise.all([first, later]);
        assert.deepEqual(JSON.parse(await store.text(1n, 'ext/json')), { a: 1, b: 1, c: 1 });
        assert.equal(runs, 2);
        await store.close();
    });

    test(`${kind}: a change that names again the stale read it was refused for is thrown`, async () => {
        const store = await open();
        const stale = await store.version(1n);
        await store.commit([{ kind: 'textValue', entity: 1n, field: 'ext/json', text: '{}' }]);
        let runs = 0;
        await assert.rejects(changing(async () => {
            runs++;
            await store.commit([{ kind: 'textValue', entity: 1n, field: 'ext/json', text: '{"x":1}', basis: stale }]);
        }), Conflict);
        assert.equal(runs, 2);
        await store.close();
    });
}
