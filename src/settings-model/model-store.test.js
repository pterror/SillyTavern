import { afterAll, test } from 'bun:test';
import { DERIVED_SEQUENCES } from '../instruct-template-format.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { loadEngine } from '../../engine/load.js';
import { LibraryEngine, cardParts } from '../library-engine.js';
import { STATEMENT_PREFIX, TYPE } from '../library-codes.js';
import { readCatalog, readDraft, writeDrafts } from './model-store.js';
import { biasListFromUpstream } from './sampler-presets.js';
import { draft } from './entity-draft.js';
import { presetDraft, presetOf, sectionFile, sectionStatements } from './presets.js';
import { FOLDED_CC_KEYS } from './merged-prompts.js';
import { CONNECTION_PRESET_KEYS } from '../../public/scripts/chat-completion-defaults.js';
import { singles, singlesOf } from '../settings-cascade.js';
import { testTmpdir } from '../../tests/util/temp-run-root.js';

const root = fs.mkdtempSync(path.join(testTmpdir(), 'model-store-test-'));
const CONTENT = path.join(import.meta.dirname, '../../default/content');
/** @type {LibraryEngine[]} */
const opened = [];
afterAll(async () => {
    for (const lib of opened) await lib.close();
    fs.rmSync(root, { recursive: true, force: true });
});

/**
 * @param {string} name
 */
async function open(name) {
    const lib = await LibraryEngine.open(loadEngine().binding, path.join(root, name));
    opened.push(lib);
    return lib;
}

const json = value => JSON.parse(JSON.stringify(value));

test('round-trips a chat completion preset', async () => {
    const lib = await open('preset');
    const file = JSON.parse(fs.readFileSync(path.join(CONTENT, 'presets/openai/Default.json'), 'utf8'));
    /** @type {string[]} */
    const leftOut = [];
    const preset = presetDraft('p1', 'Default', singles(sectionStatements('preset.openai', file, key => leftOut.push(key))));
    // Per-source model list options: no setting holds them.
    assert.deepEqual(leftOut, ['chutes_sort_models', 'electronhub_sort_models', 'electronhub_group_models', 'proxy_password'].filter(key => Object.hasOwn(file, key)));
    for (const key of leftOut) delete file[key];
    // `migrateChatCompletionSettings` moves these to the connection keys `sort_models` and `group_models`.
    delete file.openrouter_group_models;
    delete file.openrouter_sort_models;
    // Connection keys belong to connection presets; sampler presets drop them silently.
    for (const key of CONNECTION_PRESET_KEYS) delete file[key];
    // `bias_preset_selected` is a switch on its own preset (`withBiasChoice`).
    delete file.bias_preset_selected;
    // FOLDED_CC_KEYS are stated only where they differ from upstream's default.
    for (const [key, { shipped }] of Object.entries(FOLDED_CC_KEYS)) if (file[key] === shipped) delete file[key];
    await writeDrafts(lib, [preset]);
    const read = await readDraft(lib, TYPE.preset, 'p1');
    assert.deepEqual(read, json(preset));
    const written = sectionFile('preset.openai', singlesOf(presetOf(/** @type {any} */ (read))));
    // The prompt list is written in full, with every field and the places the file lacks.
    const texts = (/** @type {any} */ { prompts }) => Object.fromEntries(['main', 'nsfw', 'jailbreak'].map(id => [id, prompts.find((/** @type {any} */ prompt) => prompt.identifier === id).content]));
    assert.deepEqual(texts(written), texts(file));
    for (const key of ['prompts', 'prompt_order', 'wi_format']) {
        delete file[key];
        delete written[key];
    }
    assert.deepEqual(written, json(file));
});

test('keeps text and JSON values apart', async () => {
    const lib = await open('values');
    const d = draft(TYPE.preset, 'T', { a: 'text', b: '"quoted"', c: 1, d: true, e: null, f: { x: [1] } }, { 0: ['6', '0', '1'] });
    await writeDrafts(lib, [d]);
    assert.deepEqual(await readDraft(lib, TYPE.preset, 'T'), d);
});

test('replaces only what changed on rewrite', async () => {
    const lib = await open('rewrite');
    const prompts = [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }, { id: 'c', text: 'C' }];
    const first = presetDraft('P', 'P', singles({ 'chat/temperature': 1, 'prompt/layout': prompts, 'chat/top_p': 1 }));
    await writeDrafts(lib, [first]);
    const second = presetDraft('P', 'P', singles({ 'chat/temperature': 0.5, 'prompt/layout': [prompts[2], { id: 'a', text: 'A2' }] }));
    await writeDrafts(lib, [second]);
    assert.deepEqual(await readDraft(lib, TYPE.preset, 'P'), json(second));
});

test('stores refs as ids', async () => {
    const lib = await open('refs');
    const connection = draft(TYPE.connection, 'c1', { type: 'openai:claude', model: 'claude-x' });
    const user = draft(TYPE.user, 'u', { 's:capability.captioning': 'c1', 's:proxy': 'Mine' });
    const ids = await writeDrafts(lib, [connection, user]);
    const [stored] = await lib.entities([ids.get(`${TYPE.user}:u`)]);
    const connectionValue = stored.values.find(v => v.field === 's:capability.captioning');
    assert.equal(connectionValue.text, String(ids.get(`${TYPE.connection}:c1`)));
    assert.notEqual((await lib.ids(TYPE.proxy, ['Mine']))[0], null);
    assert.deepEqual(await readDraft(lib, TYPE.user, 'u'), json(user));
});

test('round-trips nested part lists', async () => {
    const lib = await open('lists');
    const { list } = biasListFromUpstream('Mine', [{ id: 'b1', text: 'hi', value: 5 }, { id: 'b2', text: 'yo', value: -5 }]);
    await writeDrafts(lib, [list]);
    assert.deepEqual(await readDraft(lib, TYPE.biasList, 'Mine'), json(list));
});

test('keeps history for every write', async () => {
    const lib = await open('history');
    const d = draft(TYPE.proxy, 'P', { url: 'http://a', password: '' });
    const ids = await writeDrafts(lib, [d]);
    await writeDrafts(lib, [draft(TYPE.proxy, 'P', { url: 'http://b', password: '' })]);
    const id = ids.get(`${TYPE.proxy}:P`);
    const history = await lib.store.worldQuery('history', { entity: id, field: 'url', limit: 10 });
    assert.deepEqual(history.changes.map(c => c.kind), ['set', 'set']);
});

test('pages a catalog in key order', async () => {
    const lib = await open('catalog');
    const proxies = ['b', 'a', 'c', 'd'].map(name => draft(TYPE.proxy, name, { url: `http://${name}`, password: '' }));
    await writeDrafts(lib, proxies);
    const first = await readCatalog(lib, TYPE.proxy, { limit: 3 });
    assert.deepEqual(first.drafts.map(d => d.key), ['a', 'b', 'c']);
    assert.equal(first.more, true);
    const rest = await readCatalog(lib, TYPE.proxy, { after: 'c', limit: 3 });
    assert.deepEqual([rest.drafts.map(d => d.key), rest.more], [['d'], false]);
    assert.deepEqual(rest.drafts[0], json(proxies[3]));
});

test('keeps character statements through a card write', async () => {
    const lib = await open('statements');
    const card = name => JSON.stringify({ name, description: '', personality: '', scenario: '', first_mes: 'Hello.', mes_example: '', spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: '', personality: '', scenario: '', first_mes: 'Hello.', mes_example: '', creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: [], tags: [], creator: '', character_version: '', extensions: {} } });
    const { id } = await lib.writeCard({ avatar: 'cara.png' }, card('Cara'));
    await lib.store.commit([{ kind: 'jsonValue', entity: id, field: `${STATEMENT_PREFIX}personas`, json: '["7"]' }]);
    await lib.writeCard(id, card('Cara Prime'));
    const [stored] = await lib.entities([id]);
    assert.equal(stored.values.find(v => v.field === `${STATEMENT_PREFIX}personas`)?.json, '["7"]');
    const parts = cardParts(stored);
    assert.equal(parts.columns.name, 'Cara Prime');
    assert.deepEqual(parts.extra.filter(x => x.path.startsWith(STATEMENT_PREFIX)), []);
});

test('keeps an instruct sequence not set apart from one set to empty', async () => {
    const lib = await open('instruct-empty');
    const file = JSON.parse(fs.readFileSync(path.join(CONTENT, 'presets/instruct/OpenAI Harmony (Thinking).json'), 'utf8'));
    // Retired key: no setting holds it.
    delete file.activation_regex;
    assert.equal(file.last_output_sequence, null);
    assert.equal(file.first_output_sequence, '');
    await writeDrafts(lib, [presetDraft('h', 'Harmony', singles(sectionStatements('template.instruct', file)))]);
    const read = await readDraft(lib, TYPE.preset, 'h');
    assert.ok(read);
    const { name, ...rest } = file;
    assert.equal(name, 'OpenAI Harmony (Thinking)');
    // An unset sequence ('') stays unset: the file omits it, which upstream reads as ''.
    const notSet = (/** @type {string} */ key, /** @type {unknown} */ value) => Object.hasOwn(DERIVED_SEQUENCES, key) && !key.startsWith('system_') && value === '';
    assert.deepEqual(sectionFile('template.instruct', singlesOf(presetOf(read))), Object.fromEntries(Object.entries(rest).filter(([key, value]) => !notSet(key, value))));
});
