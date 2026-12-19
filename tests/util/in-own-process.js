import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { testTmpdir } from './temp-run-root.js';

const REPO = path.resolve(import.meta.dirname, '../..');

/**
 * Calls export `name` of module `file` with `args` in a child process with the store engine set, and returns the
 * result through JSON (bigints as strings). Needed because a closed store keeps its files open until its process
 * exits, and scripts refuse to run while another process has a store open.
 * @param {string} file an absolute path
 * @param {string} name
 * @param {...unknown} args JSON-serialized
 * @returns {any}
 */
export function inOwnProcess(file, name, ...args) {
    const out = path.join(fs.mkdtempSync(path.join(testTmpdir(), 'in-own-process-')), 'result.json');
    const at = (/** @type {string} */ module) => JSON.stringify(path.join(REPO, module));
    const module = `
        const { setConfigFilePath } = await import(${at('src/util.js')});
        setConfigFilePath(${at('default/config.yaml')});
        const stores = await import(${at('src/user-stores.js')});
        const { loadEngine } = await import(${at('engine/load.js')});
        stores.setStoreEngine(() => loadEngine().binding);
        const result = await (await import(${JSON.stringify(file)}))[${JSON.stringify(name)}](...${JSON.stringify(args)});
        await stores.closeUserStores();
        (await import('node:fs')).writeFileSync(${JSON.stringify(out)}, JSON.stringify(result ?? null, (_, v) => (typeof v === 'bigint' ? String(v) : v)));
        process.exit(0);
    `;
    try {
        execFileSync(process.execPath, ['--input-type=module', '-e', module], { encoding: 'utf8', stdio: ['ignore', 'ignore', 'inherit'] });
        return JSON.parse(fs.readFileSync(out, 'utf8'));
    } finally {
        fs.rmSync(path.dirname(out), { recursive: true, force: true });
    }
}
