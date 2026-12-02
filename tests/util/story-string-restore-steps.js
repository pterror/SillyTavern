import fs from 'node:fs';
import path from 'node:path';

import { userStore } from '../../src/user-stores.js';
import { readDraft, writeDrafts } from '../../src/settings-model/model-store.js';
import { draft } from '../../src/settings-model/entity-draft.js';
import { contextWithStoryPrompts } from '../../src/settings-model/story-string.js';
import { findStoryStringConversions } from '../../src/settings-model/story-string-audit.js';
import { readUserModel, writeUserModel } from '../../src/settings-model/user-store.js';
import { TYPE } from '../../src/library-codes.js';
import { convertAsBeforeConditions, legacyStoryStringUser } from './legacy-story-strings.js';

const UPSTREAM = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../../src/prompt/story-string-upstream.json'), 'utf8'));

/**
 * A user with upstream's context templates, each converted into its markers alone, by a change with no user or session.
 * @param {string} dataRoot
 * @param {string} handle
 * @returns {Promise<{ directories: any, found: import('../../src/settings-model/story-string-audit.js').ConvertedStoryString[], promptsChange: bigint }>}
 *   the conversions, and the change of the first template's list
 */
export async function upstreamWithLostParts(dataRoot, handle) {
    const directories = await legacyStoryStringUser(dataRoot, handle);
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
    const found = await findStoryStringConversions(lib.store);
    const [id] = await lib.ids(TYPE.template, [`context:${names[0]}`]);
    const { changes } = await lib.store.worldQuery('history', { entity: id, field: 'prompts', limit: 1 });
    return { directories, found, promptsChange: changes[0].id };
}

export const EDITED_STORY_STRING = '{{#if system}}{{system}}\n{{/if}}{{#if scenario}}Scenario: {{scenario}}\n{{/if}}';
export const USER_STORY_STRING = '{{#if persona}}{{persona}}\n{{else}}{{user}} has no persona.\n{{/if}}';
export const LEVEL_STORY_STRING = '{{#if description}}{{description}}\n{{/if}}{{group}}';

/**
 * A user whose story strings were converted as before conditions existed, by a change with no user or session: the
 * legacy template, `USER_STORY_STRING` at the user's level and `LEVEL_STORY_STRING` at `x.png`'s, upstream's DreamGen Role-Play V1 ChatML (with else branches), and the template `Edited`, whose list the
 * user then edited.
 * @param {string} dataRoot
 * @param {string} handle
 * @returns {Promise<{ directories: any, found: import('../../src/settings-model/story-string-audit.js').ConvertedStoryString[], edit: bigint, edited: unknown[] }>}
 *   the conversions, and the user's change of `Edited`'s list and the list it left
 */
export async function convertedBeforeConditions(dataRoot, handle) {
    const directories = await legacyStoryStringUser(dataRoot, handle);
    const dreamgen = 'DreamGen Role-Play V1 ChatML';
    const { lib } = await userStore(directories);
    await writeDrafts(lib, [
        draft(TYPE.template, `context:${dreamgen}`, { ...UPSTREAM[dreamgen].context }),
        draft(TYPE.template, 'context:Edited', { name: 'Edited', story_string: EDITED_STORY_STRING, story_string_position: 0 }),
    ]);
    const model = /** @type {any} */ (await readUserModel(lib, handle));
    const story = (/** @type {Record<string, unknown>} */ overrides, /** @type {string} */ value) => ({ ...overrides, 'template.context/story_string': value });
    const levels = { ...model.statements.levels, 'character:x.png': { ...model.statements.levels['character:x.png'], overrides: story(model.statements.levels['character:x.png'].overrides, LEVEL_STORY_STRING) } };
    await writeUserModel(lib, handle, { ...model, user: { ...model.user, overrides: story(model.user.overrides, USER_STORY_STRING) }, statements: { ...model.statements, levels } }, { previous: model });
    await convertAsBeforeConditions(lib, handle);
    const template = /** @type {import('../../src/settings-model/entity-draft.js').EntityDraft} */ (await readDraft(lib, TYPE.template, 'context:Edited'));
    const edited = structuredClone(/** @type {any[]} */ (template.values.prompts));
    edited[0].prefix = 'Mine: ';
    await writeDrafts(lib, [draft(TYPE.template, 'context:Edited', { ...template.values, prompts: edited })], { actor: { user: handle } });
    const [id] = await lib.ids(TYPE.template, ['context:Edited']);
    const { changes } = await lib.store.worldQuery('history', { entity: id, field: 'prompts', limit: 1 });
    return { directories, found: await findStoryStringConversions(lib.store), edit: changes[0].id, edited };
}

/**
 * @param {any} directories
 * @param {string} handle
 * @param {string[]} templates context template keys
 * @returns {Promise<{ next: bigint, templates: Record<string, Record<string, unknown> | undefined>, user: Record<string, unknown>, levels: Record<string, any> }>}
 *   the store's next change id, the templates' values, and the user's and levels' statements
 */
export async function storedLists(directories, handle, templates) {
    const { lib } = await userStore(directories);
    const model = /** @type {any} */ (await readUserModel(lib, handle));
    return {
        next: (await lib.nextIds()).change,
        templates: Object.fromEntries(await Promise.all(templates.map(async key => [key, (await readDraft(lib, TYPE.template, key))?.values]))),
        user: model.user.overrides,
        levels: model.statements.levels ?? {},
    };
}
