#!/usr/bin/env node
// Stored proxies (TYPE.proxy, the drawer's proxy list) -> presets stating connection/url and connection/proxy_password,
// as importUpstream makes them (proxyPresets in src/settings-model/settings-compat.js).
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const USAGE = `Usage: bun scripts/convert-proxies-to-presets.mjs <data folder>
In each user folder with a store/:
- each saved proxy -> preset stating connection/url and connection/proxy_password, named as the proxy (or
  "<name> (Proxy)" if taken); proxies a preset already states are not made again; the proxy is deleted
- the drawer's selected proxy is dropped: connection/url and connection/proxy_password already say what is in use
Idempotent. Stop the server first.`;

const [dataArg, ...rest] = process.argv.slice(2);
if (dataArg === undefined || dataArg === '--help' || rest.length > 0) {
    console.log(USAGE);
    process.exit(dataArg === '--help' ? 0 : 1);
}
const dataRoot = path.resolve(dataArg);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

const { setConfigFilePath } = await import('../src/util.js');
setConfigFilePath(path.join(ROOT, 'default', 'config.yaml'));
const { loadEngine } = await import('../engine/load.js');
const { STORE_DIR, closeUserStores, setStoreEngine, userStore } = await import('../src/user-stores.js');
const { TYPE } = await import('../src/library-codes.js');
const { presetOf, presetsIn } = await import('../src/settings-model/presets.js');
const { proxyPresets } = await import('../src/settings-model/settings-compat.js');
const { readUserModel, writeUserModel } = await import('../src/settings-model/user-store.js');
const { keyOf } = await import('../src/settings-model/keys.js');
const { processesHolding } = await import('../src/store-processes.js');
setStoreEngine(() => loadEngine().binding);

const q = JSON.stringify;

/**
 * @param {any} store
 * @param {string} handle
 * @param {(line: string) => void} say prints a change
 */
async function convert(store, handle, say) {
    const { lib } = store;
    const model = await readUserModel(lib, handle);
    if (model === null) return;
    const proxies = model.entities.filter(e => e.type === TYPE.proxy);
    if (proxies.length === 0 && model.statements.proxy === undefined) return;
    const drafts = proxyPresets(proxies.map(e => ({ name: e.key, ...e.values })), presetsIn(model.entities), hint => keyOf(handle, hint));
    for (const draft of drafts) say(`created preset ${q(presetOf(draft).name)}`);
    for (const proxy of proxies) say(`removed proxy ${q(proxy.key)}`);
    const statements = { ...model.statements };
    delete statements.proxy;
    const next = { ...model, statements, entities: [...model.entities.filter(e => e.type !== TYPE.proxy), ...drafts] };
    const { warnings } = await writeUserModel(lib, handle, next, { previous: model, actor: { user: handle, session: 'convert-proxies-to-presets' } });
    for (const warning of warnings) say(`warning: ${warning}`);
}

const handles = (fs.existsSync(dataRoot) ? fs.readdirSync(dataRoot) : []).filter(handle => fs.existsSync(path.join(dataRoot, handle, STORE_DIR))).sort();
if (!handles.length) {
    console.error(`error: no ${STORE_DIR}/ under ${q(dataRoot)}`);
    process.exit(1);
}
const holders = processesHolding(handles.map(handle => fs.realpathSync(path.join(dataRoot, handle, STORE_DIR))));
if (holders?.length) {
    console.error(`error: stores held by pid ${holders.join(',')}`);
    process.exit(1);
}
try {
    for (const handle of handles) {
        const say = (/** @type {string} */ line) => console.log(handles.length > 1 ? `${handle}: ${line}` : line);
        await convert(await userStore({ root: path.join(dataRoot, handle) }, handle), handle, say);
    }
} finally {
    await closeUserStores();
}
