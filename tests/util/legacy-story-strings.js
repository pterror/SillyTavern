import fs from 'node:fs';
import path from 'node:path';

import { USER_DIRECTORY_TEMPLATE } from '../../src/constants.js';
import { closeUserStores, userStore } from '../../src/user-stores.js';
import { openSettingsDocument } from '../../src/settings-document.js';
import { setSettingsDocument } from '../../src/settings-documents.js';
import { readCatalog, writeDrafts } from '../../src/settings-model/model-store.js';
import { contextWithStoryPrompts, overridesWithStoryPrompts } from '../../src/settings-model/story-string.js';
import { storyPromptOrderOf } from '../../public/scripts/story-prompts.js';
import { draft } from '../../src/settings-model/entity-draft.js';
import { readUserModel, writeUserModel } from '../../src/settings-model/user-store.js';
import { TYPE } from '../../src/library-codes.js';

const SETTINGS = path.join(import.meta.dirname, '../../default/content/settings.json');

/**
 * A user whose store holds story strings as stores did before context templates had prompt lists: in the context
 * template `context:Legacy`, at the user's level, and at the level of the character `x.png`. Leaves every store closed.
 * The store's engine must be set (`setStoreEngine`).
 * @param {string} dataRoot
 * @param {string} handle
 * @returns {Promise<any>} the user's directories
 */
export async function legacyStoryStringUser(dataRoot, handle) {
    /** @type {any} */
    const directories = Object.fromEntries(Object.entries(USER_DIRECTORY_TEMPLATE).map(([key, sub]) => [key, path.join(dataRoot, handle, sub)]));
    for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(SETTINGS, path.join(directories.root, 'settings.json'));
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
 * @param {import('../../public/scripts/story-prompts.js').StoryPrompt[]} prompts
 * @returns {import('../../public/scripts/story-prompts.js').StoryPrompt[]} the list as converting before conditions
 *   existed left it: no entry has a condition, and an else branch's text is gone
 */
function unconditioned(prompts) {
    return prompts.filter(prompt => !(prompt.when && 'empty' in prompt.when)).map(({ when, ...prompt }) => prompt);
}

/**
 * Converts the story strings the store's context templates hold as the pass that ran with no user or session when a
 * store opened did before conditions existed: into lists without them.
 * @param {import('../../src/library-engine.js').LibraryEngine} lib
 */
export async function convertTemplatesAsBeforeConditions(lib) {
    const templates = [];
    for (let after = null; ;) {
        const page = await readCatalog(lib, TYPE.template, { after, limit: 500 });
        for (const template of page.drafts) {
            if (!template.key.startsWith('context:') || typeof template.values.story_string !== 'string') continue;
            const { context } = contextWithStoryPrompts(template.values);
            const prompts = unconditioned(context.prompts);
            templates.push(draft(TYPE.template, template.key, { ...context, prompts, prompt_order: storyPromptOrderOf(prompts) }));
        }
        if (!page.more) break;
        after = page.last;
    }
    await writeDrafts(lib, templates);
}

/**
 * `convertTemplatesAsBeforeConditions`, and as that pass did, the story strings stated at the user's and the levels.
 * @param {import('../../src/library-engine.js').LibraryEngine} lib
 * @param {string} handle
 */
export async function convertAsBeforeConditions(lib, handle) {
    await convertTemplatesAsBeforeConditions(lib);
    const model = /** @type {any} */ (await readUserModel(lib, handle));
    const stated = (/** @type {Record<string, unknown>} */ overrides) => {
        const converted = overridesWithStoryPrompts(overrides, '', []);
        if (!converted) return overrides;
        const prompts = unconditioned(/** @type {any} */ (converted)['template.context/prompts']);
        return { ...converted, 'template.context/prompts': prompts, 'template.context/prompt_order': storyPromptOrderOf(prompts) };
    };
    const levels = Object.fromEntries(Object.entries(model.statements.levels ?? {}).map(([id, level]) => [id, { ...level, overrides: stated(level.overrides) }]));
    await writeUserModel(lib, handle, { ...model, user: { ...model.user, overrides: stated(model.user.overrides) }, statements: { ...model.statements, levels } }, { previous: model });
}
