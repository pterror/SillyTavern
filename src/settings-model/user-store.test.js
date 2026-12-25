import { afterAll, test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { loadEngine } from '../../engine/load.js';
import { LibraryEngine } from '../library-engine.js';
import { STATEMENT_PREFIX, TYPE } from '../library-codes.js';
import { assemble, importUpstream } from './settings-compat.js';
import { readUserModel, writeUserModel } from './user-store.js';
import { presetOf, presetsFromFiles, sectionFile } from './presets.js';
import { changed, singlesOf } from '../settings-cascade.js';
import { testTmpdir } from '../../tests/util/temp-run-root.js';

const root = fs.mkdtempSync(path.join(testTmpdir(), 'user-store-test-'));
const CONTENT = path.join(import.meta.dirname, '../../default/content');
const SHIPPED = JSON.parse(fs.readFileSync(path.join(CONTENT, 'settings.json'), 'utf8'));
const FOLDERS = {
    'preset.openai': 'presets/openai', 'preset.textgenerationwebui': 'presets/textgen', 'preset.novel': 'presets/novel', 'preset.kobold': 'presets/kobold',
    'template.instruct': 'presets/instruct', 'template.context': 'presets/context', 'template.sysprompt': 'presets/sysprompt', 'template.reasoning': 'presets/reasoning',
    'theme': 'themes',
};
/**
 * @param {string} section
 * @returns {{ name: string, file: Record<string, any> }[]}
 */
function shippedFiles(section) {
    const folder = path.join(CONTENT, FOLDERS[section]);
    return fs.readdirSync(folder).filter(f => f.endsWith('.json')).map(f => ({ name: f.slice(0, -'.json'.length), file: JSON.parse(fs.readFileSync(path.join(folder, f), 'utf8')) }));
}

/**
 * @param {Record<string, any>} settings
 * @param {(hint: string) => string} [newKey]
 */
function imported(settings, newKey = keys()) {
    const files = presetsFromFiles(shippedFiles, newKey);
    const model = importUpstream(settings, { presets: files.presets, newKey });
    return { ...model, entities: [...files.drafts, ...model.entities] };
}
/** @type {LibraryEngine[]} */
const opened = [];
afterAll(async () => {
    for (const lib of opened) await lib.close();
    fs.rmSync(root, { recursive: true, force: true });
});

function keys() {
    let n = 0;
    return () => `00000000-0000-0000-0000-${String(++n).padStart(12, '0')}`;
}

const card = name => JSON.stringify({ name, description: '', personality: '', scenario: '', first_mes: 'Hi.', mes_example: '', spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: '', personality: '', scenario: '', first_mes: 'Hi.', mes_example: '', creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: [], tags: [], creator: '', character_version: '', extensions: {} } });

/** @param {string[]} [selected] */
function everything(selected = []) {
    const settings = structuredClone(SHIPPED);
    const record = { description: 'd', position: 0, depth: 2, role: 0, lorebook: 'Ann lore', title: '', connections: [{ type: 'character', id: 'Bob.png' }] };
    Object.assign(settings.power_user, {
        default_persona: 'a.png',
        persona_data: { 'a.png': { name: 'Ann', ...record } },
        personas: { 'a.png': 'Ann' },
        persona_descriptions: { 'a.png': record },
        servers: [{ label: 'kobold', url: 'http://127.0.0.1:5001', lastConnection: 5 }],
        model_templates_mappings: { 'm.gguf': { instruct: 'ChatML', context: 'ChatML' } },
    });
    settings.world_info_settings.world_info = { globalSelect: selected };
    settings.user_avatar = 'a.png';
    settings.username = 'Ann';
    settings.proxies = [{ name: 'None', url: '', password: '' }, { name: 'P', url: 'http://p', password: 'x' }];
    settings.selected_proxy = { name: 'P', url: 'http://p', password: 'x' };
    settings.oai_settings.chat_completion_source = 'claude';
    settings.oai_settings.claude_model = 'claude-x';
    Object.assign(settings.extension_settings, {
        connectionManager: { profiles: [{ id: 'p1', mode: 'cc', name: 'Claude', api: 'claude', preset: 'Default', exclude: [] }], selectedProfile: 'p1' },
        regex: [
            { id: 'r2', scriptName: 'second', findRegex: '/b/', replaceString: '', trimStrings: [], placement: [2], disabled: false, markdownOnly: false, promptOnly: false, runOnEdit: true, substituteRegex: 0, minDepth: null, maxDepth: null },
            { id: 'r1', scriptName: 'first', findRegex: '/a/', replaceString: '', trimStrings: [], placement: [1], disabled: false, markdownOnly: false, promptOnly: false, runOnEdit: true, substituteRegex: 0, minDepth: null, maxDepth: null },
        ],
        regex_presets: [{ id: 'rp', name: 'Mine', isSelected: true, global: [{ id: 'r1' }], scoped: [], preset: [] }],
        attachments: [{ url: '/f.txt', size: 1, name: 'f.txt', created: 1 }],
        character_attachments: { 'Bob.png': [{ url: '/g.txt', size: 2, name: 'g.txt', created: 2 }] },
        disabled_attachments: ['/f.txt'],
    });
    settings.extension_settings.caption = { ...settings.extension_settings.caption, source: 'multimodal', multimodal_api: 'anthropic' };
    settings.extension_settings.tts = { ...settings.extension_settings.tts, currentProvider: 'System' };
    return settings;
}

test('round-trips a user model through the store', async () => {
    const lib = await LibraryEngine.open(loadEngine().binding, path.join(root, 'everything'));
    opened.push(lib);
    const { id: bob } = await lib.writeCard({ avatar: 'Bob.png' }, card('Bob'));
    const books = await Promise.all(['Shared lore', 'Ann lore'].map(async name => String((await lib.books.create(name, { entries: {} })).book)));
    const settings = everything(books);
    const model = imported(settings);
    const { warnings } = await writeUserModel(lib, 'default-user', model);
    assert.deepEqual(warnings, []);
    const back = await readUserModel(lib, 'default-user');
    assert.ok(back);
    const before = assemble({ ...JSON.parse(JSON.stringify(model)), elsewhere: {} }).settings;
    const after = assemble(/** @type {any} */ (back)).settings;
    assert.ok(isDeepStrictEqual(after, before), JSON.stringify(diff(before, after)).slice(0, 2000));
    const [stored] = await lib.entities([bob]);
    assert.ok(stored?.values.some(v => v.field === `${STATEMENT_PREFIX}dataBank`), 'a character has its data bank files');
});

test('keeps the data bank files of a missing character with a warning', async () => {
    const lib = await LibraryEngine.open(loadEngine().binding, path.join(root, 'missing'));
    opened.push(lib);
    const model = imported(everything());
    const { warnings } = await writeUserModel(lib, 'default-user', model);
    assert.ok(warnings.some(w => w.includes('Bob.png')));
    const back = await readUserModel(lib, 'default-user');
    assert.deepEqual(back?.statements.dataBank?.characters, [{ avatar: 'Bob.png', files: ['/g.txt'] }]);
    const again = await writeUserModel(lib, 'default-user', /** @type {any} */ (back), { previous: back ?? undefined });
    assert.ok(!again.warnings.some(w => w.includes('Bob.png')));
});

test('keeps chosen books by id', async () => {
    const lib = await LibraryEngine.open(loadEngine().binding, path.join(root, 'choices'));
    opened.push(lib);
    const { book: shared } = await lib.books.create('Shared lore', { entries: {} });
    const model = imported(everything([String(shared), '999999']));
    const { warnings, selected } = await writeUserModel(lib, 'default-user', model);
    assert.deepEqual(warnings.filter(w => w.includes('lore')), [
        'world_info_settings.world_info.globalSelect names "999999", which is no lorebook; left out',
    ]);
    assert.deepEqual(selected, [String(shared)]);
    const [user] = await lib.ids(TYPE.user, ['default-user']);
    const stored = (await lib.entities([user]))[0]?.values.find(v => v.field === 'o:world_info_settings.world_info');
    assert.equal(stored, undefined, 'selection is not a user setting');

    assert.equal(await lib.books.rename(shared, 'Renamed lore'), 'ok');
    const { book: other } = await lib.books.create('Renamed lore', { entries: {} });
    const back = /** @type {any} */ (await readUserModel(lib, 'default-user'));
    assert.deepEqual(singlesOf(back.user)['world_info/books'], { globalSelect: [String(shared)] });
    const next = structuredClone(back);
    next.user.statements = changed(next.user.statements, { set: { 'world_info/books': { globalSelect: [other, shared, other].map(String) } } });
    const again = await writeUserModel(lib, 'default-user', next, { previous: back });
    assert.deepEqual(again.warnings, []);
    assert.deepEqual(again.selected, [other, shared].map(String));
    const userModel = /** @type {any} */ (await readUserModel(lib, 'default-user'));
    assert.deepEqual(singlesOf(userModel.user)['world_info/books'], { globalSelect: [other, shared].map(String) });
});

/**
 * @param {any} a
 * @param {any} b
 * @param {string} [at]
 * @returns {string[]}
 */
function diff(a, b, at = '') {
    if (isDeepStrictEqual(a, b)) return [];
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return [`${at}: ${JSON.stringify(a)?.slice(0, 120)} → ${JSON.stringify(b)?.slice(0, 120)}`];
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(k => diff(a[k], b[k], `${at}.${k}`));
}

test('stores the presets with the model', async () => {
    const lib = await LibraryEngine.open(loadEngine().binding, path.join(root, 'presets'));
    opened.push(lib);
    const model = imported(everything());
    await writeUserModel(lib, 'default-user', model);
    const back = /** @type {any} */ (await readUserModel(lib, 'default-user'));
    const presets = back.entities.filter((/** @type {any} */ e) => e.type === TYPE.preset).map(presetOf);
    const deterministic = presets.find((/** @type {any} */ p) => p.name === 'Deterministic (Text Completion)' && Object.hasOwn(singlesOf(p), 'text/temp'));
    const file = shippedFiles('preset.textgenerationwebui').find(f => f.name === 'Deterministic')?.file;
    // `rep_pen_size`: upstream's old name for the repetition penalty range; no setting holds it.
    delete file.rep_pen_size;
    assert.deepEqual(sectionFile('preset.textgenerationwebui', singlesOf(deterministic)), file);
    const azure = presets.find((/** @type {any} */ p) => p.name === 'Azure');
    // `chat_width`: upstream's percentage chat width; no setting holds it since `theme/chat_width_max` became the one width.
    const { name, chat_width: _percent, ...theme } = /** @type {Record<string, any>} */ (shippedFiles('theme').find(f => f.name === 'Azure')).file;
    assert.equal(name, 'Azure');
    assert.deepEqual(sectionFile('theme', singlesOf(azure)), theme);
});
