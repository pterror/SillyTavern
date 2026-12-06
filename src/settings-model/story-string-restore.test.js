import { afterAll, test } from 'bun:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { testTmpdir } from '../../tests/util/temp-run-root.js';
import { inOwnProcess } from '../../tests/util/in-own-process.js';

const { setStoreEngine, closeUserStores, userStore } = await import('../user-stores.js');
const { loadEngine } = await import('../../engine/load.js');
const { contextWithStoryPrompts, overridesWithStoryPrompts } = await import('./story-string.js');
const { USER_STORY_STRING, LEVEL_STORY_STRING } = await import('../../tests/util/story-string-restore-steps.js');

const SCRIPT = path.join(import.meta.dirname, '../../scripts/restore-story-strings.mjs');
const STEPS = path.join(import.meta.dirname, '../../tests/util/story-string-restore-steps.js');
const UPSTREAM = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../prompt/story-string-upstream.json'), 'utf8'));
setStoreEngine(() => loadEngine().binding);
const dataRoot = fs.mkdtempSync(path.join(testTmpdir(), 'story-string-restore-test-'));
afterAll(async () => {
    await closeUserStores();
    fs.rmSync(dataRoot, { recursive: true, force: true });
});

/**
 * @param {string[]} args
 */
function run(...args) {
    const { stdout, stderr, status } = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
    return { out: stdout + stderr, status };
}

test('takes a story string a conversion lost parts of back from history and converts it again, refusing other changes', () => {
    const names = Object.keys(UPSTREAM);
    const { directories, found, promptsChange } = inOwnProcess(STEPS, 'upstreamWithLostParts', path.join(dataRoot, 'one'), 'restored');
    const store = path.join(directories.root, 'store');
    const [chatml, llama] = names.map(name => found.find((/** @type {any} */ f) => f.where === `context:${name}`).revertTo);

    const targets = [`${names[0]}=${chatml}`, `${names[1]}=${llama}`].flatMap(target => ['--revert', target]);
    const report = [
        `${names[0]}: story string of change ${chatml} to convert into its list; converts whole`,
        `${names[1]}: story string of change ${llama} to convert into its list; converts whole`,
        'Dry run: nothing was written. Run again with --write to apply.',
        '',
    ].join('\n');
    assert.deepEqual(run('--store', store, ...targets), { out: report, status: 0 });
    assert.deepEqual(run('--store', store, ...targets), { out: report, status: 0 }, 'a dry run writes nothing');

    assert.deepEqual(run('--store', store, '--revert', `${names[0]}=${promptsChange}`, '--write'), {
        out: `Refused, nothing written: change ${promptsChange} isn't a change of the story string of ${JSON.stringify(names[0])}\n`, status: 1,
    });
    assert.deepEqual(run('--store', store, '--revert', `${names[0]}=${llama}`, '--write'), {
        out: `Refused, nothing written: change ${llama} isn't a change of the story string of ${JSON.stringify(names[0])}\n`, status: 1,
    });
    assert.equal(run('--store', store, ...targets).out, report, 'a refused run writes nothing');

    assert.deepEqual(run('--store', store, ...targets, '--write'), { out: report.replaceAll('to convert into its list', 'converted into its list').replace('Dry run: nothing was written. Run again with --write to apply.\n', ''), status: 0 });
    const { templates } = inOwnProcess(STEPS, 'storedLists', directories, 'restored', names.map(name => `context:${name}`));
    for (const name of names) {
        const template = templates[`context:${name}`];
        const converted = contextWithStoryPrompts(UPSTREAM[name].context).context;
        assert.equal(template.story_string, undefined);
        assert.deepEqual(template.prompts, converted.prompts);
        assert.deepEqual(template.prompt_order, converted.prompt_order);
        assert.ok(template.prompts.some((/** @type {any} */ prompt) => prompt.when && 'empty' in prompt.when), 'the else branches are back');
    }
});

test('converts again every story string a conversion with no user or session removed, but what was edited since; again, changes nothing', async () => {
    const root = path.join(dataRoot, 'every');
    const handle = 'every';
    const dreamgen = 'DreamGen Role-Play V1 ChatML';
    const keys = ['context:Legacy', `context:${dreamgen}`, 'context:Edited'];
    const { directories, found, edit, edited } = inOwnProcess(STEPS, 'convertedBeforeConditions', root, handle);
    const seeded = inOwnProcess(STEPS, 'storedLists', directories, handle, keys);
    assert.ok(seeded.templates[`context:${dreamgen}`].prompts.every((/** @type {any} */ prompt) => prompt.when === undefined), 'converted as before conditions existed');

    const at = (/** @type {string} */ where) => found.find((/** @type {any} */ f) => f.where === where);
    const head = (/** @type {string} */ where) => `  ${where}, field ${JSON.stringify(at(where).field)}, converted by change ${at(where).change}`;
    const restorable = ['context:Legacy', `context:${dreamgen}`, 'user', 'character x.png'];

    const dry = run('--data-root', root);
    assert.equal(dry.status, 0, dry.out);
    const lines = dry.out.split('\n');
    assert.equal(lines[0], `${handle}: 5 conversions found; 4 to convert again, 0 already converted again, 1 changed since and left as they are, 0 with no story string to go back to`);
    for (const where of restorable) assert.ok(lines.includes(`${head(where)}: to convert again from the story string of change ${at(where).revertTo}`), where);
    assert.ok(dry.out.includes(`${head('context:Edited')}: changed since by a user or session, so left as it is:\n    field "prompts", change ${edit}\n`));
    assert.ok(dry.out.includes([
        `${head(`context:${dreamgen}`)}: to convert again from the story string of change ${at(`context:${dreamgen}`).revertTo}`,
        '    list now:   13 entries, 10 markers, 0 sent only while their part isn\'t empty, 0 only while one is empty',
        '    list after: 15 entries, 10 markers, 10 sent only while their part isn\'t empty, 2 only while one is empty',
        '    converts whole',
    ].join('\n')), dry.out);
    assert.ok(dry.out.includes('    leaves out: context template "Legacy": the story string\'s {{#unless x}}y{{/unless}} couldn\'t be converted into the prompt list; left out\n'));
    assert.ok(dry.out.endsWith('Dry run: nothing was written. Run again with --write to apply.\n'));
    assert.deepEqual(inOwnProcess(STEPS, 'storedLists', directories, handle, keys), seeded, 'a dry run writes nothing');

    const written = run('--data-root', root, '--write');
    assert.equal(written.status, 0, written.out);
    assert.ok(written.out.startsWith(`${handle}: 5 conversions found; 4 converted again, 0 already converted again, 1 changed since and left as they are`), written.out);
    const restored = inOwnProcess(STEPS, 'storedLists', directories, handle, keys);
    assert.deepEqual(restored.templates[`context:${dreamgen}`], contextWithStoryPrompts(UPSTREAM[dreamgen].context).context);
    assert.equal(restored.templates[`context:${dreamgen}`].prompts.filter((/** @type {any} */ prompt) => prompt.when && 'empty' in prompt.when).length, 2, 'the else branches are back');
    assert.deepEqual(restored.templates['context:Edited'], seeded.templates['context:Edited'], 'an edited template is left as it is');
    assert.deepEqual(restored.templates['context:Edited'].prompts, edited);
    const stated = (/** @type {string} */ story) => /** @type {Record<string, unknown>} */ (overridesWithStoryPrompts({ 'template.context/story_string': story }, '', []));
    const persona = stated(USER_STORY_STRING);
    assert.deepEqual(restored.user['template.context/prompts'], persona['template.context/prompts']);
    assert.deepEqual(restored.user['template.context/prompt_order'], persona['template.context/prompt_order']);
    assert.deepEqual(restored.levels['character:x.png'].overrides, stated(LEVEL_STORY_STRING));
    assert.equal(/** @type {any[]} */ (persona['template.context/prompts']).filter(p => p.when && 'empty' in p.when).length, 1, 'the else branch stated at the user\'s level is back');

    const again = run('--data-root', root);
    assert.ok(again.out.startsWith(`${handle}: 5 conversions found; 0 to convert again, 4 already converted again, 1 changed since and left as they are`), again.out);
    for (const where of restorable) assert.ok(again.out.includes(`${head(where)}: already converted again from change ${at(where).revertTo}; nothing to do\n`), where);
    assert.equal(run('--data-root', root, '--write').status, 0);
    assert.deepEqual(inOwnProcess(STEPS, 'storedLists', directories, handle, keys), restored, 'running it again writes nothing');

    await userStore(directories);
    const held = run('--data-root', root, '--write');
    assert.deepEqual(held, { out: `A store is open in process ${process.pid}: stop the server and run this again. Nothing was read or written.\n`, status: 1 });
    await closeUserStores();
});
