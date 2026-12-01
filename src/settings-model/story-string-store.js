import { TYPE } from '../library-codes.js';
import { readCatalog, writeDrafts } from './model-store.js';
import { overridesWithStoryPrompts } from './story-string.js';
import { templateFromUpstream } from './templates.js';
import { readUserModel, writeUserModel } from './user-store.js';

/**
 * @typedef {object} StoredStoryString
 * @property {string} where the context template's key, `user`, or the character's or group's level id
 * @property {string[]} warnings what converting it leaves out
 */

/**
 * Finds the story strings a store holds from before context templates had prompt lists, in its context templates and
 * stated at the user's, characters' and groups' levels, and with `write` converts them into prompt lists.
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {string} handle the user whose store it is
 * @param {{ write: boolean }} options
 * @returns {Promise<StoredStoryString[]>}
 */
export async function convertStoredStoryStrings(lib, handle, { write }) {
    /** @type {StoredStoryString[]} */
    const found = [];
    /** @type {import('./entity-draft.js').EntityDraft[]} */
    const templates = [];
    for (let after = null; ;) {
        const page = await readCatalog(lib, TYPE.template, { after, limit: 500 });
        for (const template of page.drafts) {
            if (!template.key.startsWith('context:') || typeof template.values.story_string !== 'string') continue;
            /** @type {string[]} */
            const warnings = [];
            templates.push(templateFromUpstream('context', template.key.slice('context:'.length), template.values, warnings));
            found.push({ where: template.key, warnings });
        }
        if (!page.more) break;
        after = page.last;
    }
    const model = await readUserModel(lib, handle);
    if (!model) throw new Error(`${handle} has no settings in this store`);
    const converted = (/** @type {Record<string, unknown>} */ overrides, /** @type {string} */ where) => {
        /** @type {string[]} */
        const warnings = [];
        const next = overridesWithStoryPrompts(overrides, where, warnings);
        if (next) found.push({ where, warnings });
        return next;
    };
    const user = converted(model.user.overrides, 'user');
    /** @type {Record<string, any>} */
    const levels = structuredClone(model.statements.levels ?? {});
    let levelsChanged = false;
    for (const [id, level] of Object.entries(levels)) {
        const overrides = converted(level.overrides, id);
        if (!overrides) continue;
        level.overrides = overrides;
        levelsChanged = true;
    }
    if (!write || !found.length) return found;
    if (templates.length) await writeDrafts(lib, templates);
    if (user || levelsChanged) {
        const next = { ...model, user: { ...model.user, overrides: user ?? model.user.overrides }, statements: levelsChanged ? { ...model.statements, levels } : model.statements };
        await writeUserModel(lib, handle, next, { previous: model });
    }
    return found;
}
