import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { testTmpdir } from '../../tests/util/temp-run-root.js';

const { setStoreEngine, closeUserStores, userStore } = await import('../user-stores.js');
const { loadEngine } = await import('../../engine/load.js');
const { readDraft, writeDrafts } = await import('./model-store.js');
const { draft } = await import('./entity-draft.js');
const { contextWithStoryPrompts } = await import('./story-string.js');
const { findStoryStringConversions } = await import('./story-string-audit.js');
const { legacyStoryStringUser } = await import('../../tests/util/legacy-story-strings.js');
const { TYPE } = await import('../library-codes.js');

const SCRIPT = path.join(import.meta.dirname, '../../scripts/restore-story-strings.mjs');
const UPSTREAM = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../prompt/story-string-upstream.json'), 'utf8'));
setStoreEngine(() => loadEngine().binding);
const dataRoot = fs.mkdtempSync(path.join(testTmpdir(), 'story-string-restore-test-'));
after(async () => {
    await closeUserStores();
    fs.rmSync(dataRoot, { recursive: true, force: true });
});

/**
 * @param {string} store
 * @param {string[]} flags
 */
function run(store, ...flags) {
    const { stdout, stderr, status } = spawnSync(process.execPath, [SCRIPT, '--store', store, ...flags], { encoding: 'utf8' });
    return { out: stdout + stderr, status };
}

test('takes a story string a conversion lost parts of back from history and converts it again, refusing other changes', async () => {
    const directories = await legacyStoryStringUser(dataRoot, 'restored');
    const store = path.join(directories.root, 'store');
    const names = Object.keys(UPSTREAM);
    const { lib } = await userStore(directories);
    await writeDrafts(lib, names.map(name => draft(TYPE.template, `context:${name}`, { ...UPSTREAM[name].context })));
    const lost = names.map(name => {
        const rest = { ...UPSTREAM[name].context };
        delete rest.story_string;
        const prompts = contextWithStoryPrompts(UPSTREAM[name].context).context.prompts
            .filter((/** @type {any} */ prompt) => prompt.marker)
            .map((/** @type {any} */ prompt) => ({ identifier: prompt.identifier, name: prompt.name, marker: true, prefix: prompt.prefix, suffix: prompt.suffix }));
        return draft(TYPE.template, `context:${name}`, { ...rest, prompts, prompt_order: [{ character_id: 100001, order: prompts.map((/** @type {any} */ p) => ({ identifier: p.identifier, enabled: true })) }] });
    });
    await writeDrafts(lib, lost);
    const found = (await findStoryStringConversions(lib.store)).filter(f => names.some(name => f.where === `context:${name}`));
    const [chatml, llama] = names.map(name => /** @type {bigint} */ (found.find(f => f.where === `context:${name}`)?.revertTo));
    const [chatmlId] = await lib.ids(TYPE.template, [`context:${names[0]}`]);
    const { changes } = await lib.store.worldQuery('history', { entity: chatmlId, field: 'prompts', limit: 1 });
    await closeUserStores();

    const targets = [`${names[0]}=${chatml}`, `${names[1]}=${llama}`].flatMap(target => ['--revert', target]);
    const report = [
        `${names[0]}: story string of change ${chatml} to convert into its list; converts whole`,
        `${names[1]}: story string of change ${llama} to convert into its list; converts whole`,
        'Dry run: nothing was written. Run again with --write to apply.',
        '',
    ].join('\n');
    assert.deepEqual(run(store, ...targets), { out: report, status: 0 });
    assert.deepEqual(run(store, ...targets), { out: report, status: 0 }, 'a dry run writes nothing');

    assert.deepEqual(run(store, '--revert', `${names[0]}=${changes[0].id}`, '--write'), {
        out: `Refused, nothing written: change ${changes[0].id} isn't a change of the story string of ${JSON.stringify(names[0])}\n`, status: 1,
    });
    assert.deepEqual(run(store, '--revert', `${names[0]}=${llama}`, '--write'), {
        out: `Refused, nothing written: change ${llama} isn't a change of the story string of ${JSON.stringify(names[0])}\n`, status: 1,
    });
    assert.equal(run(store, ...targets).out, report, 'a refused run writes nothing');

    assert.deepEqual(run(store, ...targets, '--write'), { out: report.replaceAll('to convert into its list', 'converted into its list').replace('Dry run: nothing was written. Run again with --write to apply.\n', ''), status: 0 });
    const reopened = await userStore(directories);
    try {
        for (const name of names) {
            const template = /** @type {any} */ (await readDraft(reopened.lib, TYPE.template, `context:${name}`));
            const converted = contextWithStoryPrompts(UPSTREAM[name].context).context;
            assert.equal(template.values.story_string, undefined);
            assert.deepEqual(template.values.prompts, converted.prompts);
            assert.deepEqual(template.values.prompt_order, converted.prompt_order);
            assert.ok(template.values.prompts.some((/** @type {any} */ prompt) => prompt.when && 'empty' in prompt.when), 'the else branches are back');
        }
    } finally {
        await closeUserStores();
    }
});
