import { describe, test, expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { testTmpdir } from './util/temp-run-root.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * @param {string[]} args
 * @param {Record<string, string>} [env]
 */
function bun(args, env = {}) {
    const done = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env } });
    expect(done.stderr).toBe('');
    expect(done.status).toBe(0);
    return done.stdout.trim().split('\n');
}

/**
 * Builds the store in a child process: the script refuses a store another process has open, and a closed store's
 * files stay open in this one until garbage collection.
 * @param {Record<string, unknown>} set settings to state at tab `t`
 * @returns {string} the data root
 */
function storeWithTab(set) {
    const dataRoot = fs.mkdtempSync(path.join(testTmpdir(), 'st-convert-setting-values-'));
    const script = path.join(dataRoot, 'setup.mjs');
    fs.writeFileSync(script, `
const stores = await import(${JSON.stringify(path.join(ROOT, 'src', 'user-stores.js'))});
const { writePlace } = await import(${JSON.stringify(path.join(ROOT, 'src', 'settings-places.js'))});
const { loadEngine } = await import(${JSON.stringify(path.join(ROOT, 'engine', 'load.js'))});
const engine = loadEngine().binding;
stores.setStoreEngine(() => engine);
const store = await stores.userStore({ root: process.env.USER_ROOT }, 'u');
const set = JSON.parse(process.env.SET);
if (Object.keys(set).length) await writePlace(store, { level: 'tab', id: 't' }, { set }, { actor: { user: 'u', session: null } });
await stores.closeUserStores();
`);
    fs.mkdirSync(path.join(dataRoot, 'u'));
    bun([script], { USER_ROOT: path.join(dataRoot, 'u'), SET: JSON.stringify(set) });
    fs.rmSync(script);
    return dataRoot;
}

/** @param {string} dataRoot @param {string[]} [extra] */
const convert = (dataRoot, extra = []) => bun([path.join('scripts', 'convert-setting-values.mjs'), '--data-root', dataRoot, ...extra]);

describe('scripts/convert-setting-values.mjs', () => {
    test('says when there is nothing to convert', () => {
        expect(convert(storeWithTab({}))).toEqual(['nothing to convert']);
    });

    test('prints each conversion and the counts; a rerun has nothing to convert', () => {
        const dataRoot = storeWithTab({ 'background/tile_size': 120 });
        expect(convert(dataRoot, ['--dry-run'])).toEqual(['would convert tabView "t" background/tile_size', 'would convert 1 setting value(s) in 1 statement list(s)']);
        expect(convert(dataRoot)).toEqual(['converted tabView "t" background/tile_size', 'converted 1 setting value(s) in 1 statement list(s)']);
        expect(convert(dataRoot)).toEqual(['nothing to convert']);
    });
});
