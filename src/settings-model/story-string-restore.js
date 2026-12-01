import { TYPE } from '../library-codes.js';
import { readDraft, writeDrafts } from './model-store.js';
import { templateFromUpstream } from './templates.js';

/**
 * @typedef {object} RestoredStoryString
 * @property {string} name the context template's name
 * @property {bigint} change the change its story string is taken from
 * @property {string[]} warnings what converting it leaves out
 */

/**
 * Takes context templates' story strings back from history, as the given change of each one's `story_string` left it,
 * and converts each into the template's list in place of the list it holds. Refuses, writing nothing, unless every
 * change is a change of that template's `story_string` that left a story string.
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {{ name: string, change: bigint }[]} targets
 * @param {{ write: boolean }} options
 * @returns {Promise<RestoredStoryString[]>}
 */
export async function restoreStoryStrings(lib, targets, { write }) {
    /** @type {RestoredStoryString[]} */
    const restored = [];
    /** @type {import('./entity-draft.js').EntityDraft[]} */
    const drafts = [];
    for (const { name, change } of targets) {
        const key = `context:${name}`;
        const [id] = await lib.ids(TYPE.template, [key]);
        const template = id === null ? null : await readDraft(lib, TYPE.template, key);
        if (id === null || !template) throw new Error(`there is no context template ${JSON.stringify(name)}`);
        /** @type {{ json: boolean, value: string } | null} */
        let value;
        try {
            value = await lib.store.worldQuery('historyValue', { entity: id, field: 'story_string', id: change });
        } catch {
            throw new Error(`change ${change} isn't a change of the story string of ${JSON.stringify(name)}`);
        }
        if (!value || value.json) throw new Error(`change ${change} left no story string in ${JSON.stringify(name)}`);
        /** @type {string[]} */
        const warnings = [];
        drafts.push(templateFromUpstream('context', name, { ...template.values, story_string: value.value }, warnings));
        restored.push({ name, change, warnings });
    }
    if (write) await writeDrafts(lib, drafts);
    return restored;
}
