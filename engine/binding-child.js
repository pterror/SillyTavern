/**
 * What `binding.test.js` can only see in a process of its own: `bun binding-child.js <scenario> <dir> [callback]`. A
 * scenario is also what a worker or a test file under `--isolate` runs, by `leaveWorking`.
 */
import fs from 'node:fs';
import process from 'node:process';

import { openBinding } from './binding.js';
import { loadEngine } from './load.js';

/**
 * @param {string} text
 * @param {bigint} [entity]
 */
export const nameRecord = (text, entity = 1n) => ({ kind: 'textValue', entity, field: 1, text });

/**
 * Opens a store and leaves it writing, reading and watching, with nothing that ends it.
 * @param {string} dir
 * @param {boolean} [callback]
 * @param {(writer: number, count: number) => void} [answered]
 */
export async function leaveWorking(dir, callback, answered = () => {}) {
    const binding = openBinding(loadEngine().file, { callback });
    const store = await binding.Store.open(dir);
    store.watch(() => {});
    for (let writer = 0; writer < 8; writer++) {
        void (async () => {
            for (let count = 1; ; count++) {
                await store.commit([nameRecord(`${count}:${'x'.repeat(1000)}`, BigInt(writer + 1))]);
                answered(writer, count);
                void store.now.version(0, BigInt(writer + 1));
            }
        })();
    }
    return binding;
}

/** @type {Record<string, (dir: string, callback: boolean) => unknown>} */
const scenarios = {
    write: (dir, callback) => leaveWorking(dir, callback, (writer, count) => fs.writeSync(1, `${writer} ${count}\n`)),
    exit: async (dir, callback) => {
        await leaveWorking(dir, callback);
        setTimeout(() => process.exit(0), 100);
    },
    // Only the answers that are due keep the process running, and once they are here an open, watched store doesn't.
    due: (dir, callback) => {
        void (async () => {
            const store = await openBinding(loadEngine().file, { callback }).Store.open(dir);
            store.watch(() => {});
            await store.commit([nameRecord('kept')]);
            fs.writeSync(1, 'answered');
            process.on('exit', () => void store);
        })();
    },
    open: async dir => {
        const store = await openBinding(loadEngine().file).Store.open(dir);
        await store.close();
        process.exit(0);
    },
};

if (import.meta.main) {
    const [scenario, dir, wake] = process.argv.slice(2);
    await scenarios[scenario](dir, wake === 'callback');
}
