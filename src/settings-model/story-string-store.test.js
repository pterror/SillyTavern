import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { USER_DIRECTORY_TEMPLATE } from '../constants.js';
import { testTmpdir } from '../../tests/util/temp-run-root.js';

const { setStoreEngine, closeUserStores, userStore } = await import('../user-stores.js');
const { openSettingsDocument } = await import('../settings-document.js');
const { setSettingsDocument } = await import('../settings-documents.js');
const { loadEngine } = await import('../../engine/load.js');
const { writeDrafts, readDraft } = await import('./model-store.js');
const { draft } = await import('./entity-draft.js');
const { readUserModel, writeUserModel } = await import('./user-store.js');
const { TYPE } = await import('../library-codes.js');

const CONTENT = path.join(import.meta.dirname, '../../default/content');
const SCRIPT = path.join(import.meta.dirname, '../../scripts/convert-story-strings.mjs');
setStoreEngine(() => loadEngine().binding);
const dataRoot = fs.mkdtempSync(path.join(testTmpdir(), 'story-string-store-test-'));
after(async () => {
    await closeUserStores();
    fs.rmSync(dataRoot, { recursive: true, force: true });
});

/**
 * @param {string} handle
 * @returns {Promise<any>}
 */
async function legacyUser(handle) {
    /** @type {any} */
    const directories = Object.fromEntries(Object.entries(USER_DIRECTORY_TEMPLATE).map(([key, sub]) => [key, path.join(dataRoot, handle, sub)]));
    for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(directories.root, 'settings.json'), fs.readFileSync(path.join(CONTENT, 'settings.json')));
    await openSettingsDocument(directories, handle);
    const { lib } = await userStore(directories);
    const card = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name: 'X', data: { name: 'X', description: '', first_mes: '', extensions: {} } });
    await lib.writeCard(directories, 'x.png', card);
    await writeDrafts(lib, [draft(TYPE.template, 'context:Legacy', {
        name: 'Legacy', story_string: '{{#if scenario}}Scenario: {{scenario}}\n{{/if}}{{#unless x}}y{{/unless}}', story_string_position: 0,
    })]);
    const model = /** @type {any} */ (await readUserModel(lib, handle));
    await writeUserModel(lib, handle, {
        ...model,
        user: { ...model.user, overrides: { ...model.user.overrides, 'template.context/story_string': '{{persona}}' } },
        statements: { ...model.statements, levels: { 'character:x.png': { bundles: {}, overrides: { 'template.context/story_string': '{{description}}{{group}}' } } } },
    }, { previous: model });
    setSettingsDocument(directories, undefined);
    await closeUserStores();
    return directories;
}

/**
 * @param {string[]} flags
 */
const run = (...flags) => execFileSync(process.execPath, [SCRIPT, '--data-root', dataRoot, ...flags], { encoding: 'utf8' });

test('reports the stored story strings without writing, and converts them with --write', async () => {
    const directories = await legacyUser('converts');
    const report = [
        'converts: 3 story strings to convert',
        '  context:Legacy: leaves out',
        '    context template "Legacy": the story string\'s {{#unless x}}y{{/unless}} couldn\'t be converted into the prompt list; left out',
        '  user: converts whole',
        '  character:x.png: leaves out',
        '    character:x.png: the story string\'s {{group}} couldn\'t be converted into the prompt list; left out',
        'Dry run: nothing was written. Run again with --write to convert.',
        '',
    ].join('\n');
    assert.equal(run(), report);
    assert.equal(run(), report, 'a dry run writes nothing');

    assert.equal(run('--write'), report.replace('3 story strings to convert', '3 story strings converted').replace('Dry run: nothing was written. Run again with --write to convert.\n', ''));
    assert.equal(run(), 'converts: 0 story strings to convert\nDry run: nothing was written. Run again with --write to convert.\n');

    const { lib } = await userStore(directories);
    try {
        const legacy = /** @type {any} */ (await readDraft(lib, TYPE.template, 'context:Legacy'));
        assert.equal(legacy.values.story_string, undefined);
        assert.deepEqual(legacy.values.prompts.map((/** @type {any} */ prompt) => prompt.identifier), ['scenario']);
        const model = /** @type {any} */ (await readUserModel(lib, 'converts'));
        assert.deepEqual(model.user.overrides['template.context/prompts'].map((/** @type {any} */ prompt) => prompt.identifier), ['personaDescription']);
        assert.equal(Object.hasOwn(model.user.overrides, 'template.context/story_string'), false);
        const level = model.statements.levels['character:x.png'].overrides;
        assert.deepEqual(level['template.context/prompts'].map((/** @type {any} */ prompt) => prompt.identifier), ['charDescription']);
        assert.equal(Object.hasOwn(level, 'template.context/story_string'), false);
    } finally {
        await closeUserStores();
    }
});
