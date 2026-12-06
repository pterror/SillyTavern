import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { loadEngine } from './load.js';
import { reading } from './reads.js';
import { countCommits } from '../src/store-revision.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';

const tmp = fs.mkdtempSync(path.join(testTmpdir(), 'st-engine-reads-test-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const fav = (/** @type {bigint} */ entity, /** @type {boolean} */ on) => ({ kind: 'fav', entity, fav: on });

let n = 0;
for (const [kind, engine] of Object.entries({ native: loadEngine().binding, wasm: loadEngine({ platform: null }).binding })) {
    test(`${kind}: a reading sees one state; a reading inside it takes its own, and its writes move both on`, async () => {
        const store = countCommits(await engine.Store.open(path.join(tmp, `s${n++}`)));
        await store.commit([fav(1n, false)]);
        /** @type {() => void} */
        let go = () => {};
        const gate = new Promise(resolve => { go = () => resolve(undefined); });
        const outside = gate.then(() => store.commit([fav(1n, true)]));
        const seen = await reading(async () => {
            const revision = store.revision();
            const first = await store.fav(1n);
            go();
            await outside;
            const unmoved = [await store.fav(1n), store.revision()];
            const inner = await reading(async () => {
                const fresh = await store.fav(1n);
                await store.commit([fav(2n, true)]);
                return [fresh, await store.fav(2n)];
            });
            return { revision, first, unmoved, inner, moved: [await store.fav(1n), await store.fav(2n)] };
        });
        assert.deepEqual(seen, { revision: seen.revision, first: false, unmoved: [false, seen.revision], inner: [true, true], moved: [true, true] });
        assert.equal(await store.fav(1n), true, 'a read outside any reading sees the newest state');
        await store.close();
    });

    test(`${kind}: a released snapshot reads nothing more, and a read it began finishes`, async () => {
        const store = await engine.Store.open(path.join(tmp, `s${n++}`));
        await store.commit([fav(1n, true)]);
        const snapshot = store.snapshot();
        const begun = snapshot.fav(1n);
        snapshot.release();
        assert.throws(() => snapshot.fav(1n), /released/);
        assert.equal(await begun, true);
        await store.close();
    });
}
