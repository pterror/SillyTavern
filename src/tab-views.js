import { resolveSettingsFor } from './settings-reads.js';
import { singlesOf } from './settings-cascade.js';
import { read } from '../packages/features/settings/setting.js';
import { GREETING } from './settings.js';
import { CHAR_INFO_GREETING } from '../public/scripts/settings.js';


/**
 * Greeting shown in character info, stated at the character level. `session` and `order` identify the move that set it.
 * @typedef {{ id: number, order: number, session?: string }} SelectedGreeting
 */

/**
 * @param {unknown} value
 * @returns {SelectedGreeting | null}
 */
function selectedGreetingOf(value) {
    const v = /** @type {any} */ (value);
    if (!v || !Number.isInteger(v.id) || !Number.isSafeInteger(v.order)) return null;
    return { id: v.id, order: v.order, ...(typeof v.session === 'string' ? { session: v.session } : {}) };
}

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./settings-reads.js').SettingsContext} settingsContext tab context including the character places
 * @returns {number | null} greeting id
 */
export function selectedGreeting(directories, settingsContext) {
    return selectedGreetingOf(read(GREETING, resolveSettingsFor(directories, settingsContext, [GREETING.name]))?.value)?.id ?? null;
}

/**
 * Sets the character-level greeting unless a later move from the same tab is already stored; moves can arrive out of
 * order and the last one made wins.
 * @param {import('./settings-documents.js').OpenSettingsDocument} document
 * @param {import('./world-info-engine.js').Actor & { session: string }} actor
 * @param {bigint} character
 * @param {number} greetingId
 * @param {number} order per-tab move sequence number, increasing
 * @returns {Promise<boolean>} false if a later move already won
 */
export async function showGreeting(document, actor, character, greetingId, order) {
    let kept = true;
    await document.statePlace({ level: 'character', id: `character:${character}` }, {
        set: { [GREETING.name]: { id: greetingId, order, session: actor.session } },
        unless: (statements) => {
            const was = selectedGreetingOf(read(GREETING, singlesOf({ statements })));
            if (!was || was.session !== actor.session || was.order < order) return false;
            kept = was.order === order && was.id === greetingId;
            return true;
        },
    }, { actor });
    return kept;
}

/**
 * Greeting the tab's character editor is paged to, with the move's per-tab `order`.
 * @typedef {{ character: string, id: number, order: number }} EditorGreeting
 */

/**
 * @param {unknown} value
 * @returns {EditorGreeting | null}
 */
function editorGreetingOf(value) {
    const v = /** @type {any} */ (value);
    if (!v || typeof v.character !== 'string' || !Number.isInteger(v.id) || !Number.isSafeInteger(v.order)) return null;
    return { character: v.character, id: v.id, order: v.order };
}

/**
 * @param {import('./settings-documents.js').OpenSettingsDocument} document
 * @param {{ session: string, device: string | null }} tab
 * @returns {Promise<EditorGreeting | null>}
 */
async function statedEditorGreeting(document, tab) {
    const places = await document.placesOf(tab);
    return editorGreetingOf(document.resolve(places, [CHAR_INFO_GREETING.name])[CHAR_INFO_GREETING.name]?.value);
}

/**
 * @param {import('./settings-documents.js').OpenSettingsDocument} document
 * @param {{ session: string, device: string | null }} tab
 * @param {string} character id of the edited one; a stored greeting for another character yields null
 * @returns {Promise<number | null>} greeting id
 */
export async function editorGreeting(document, tab, character) {
    const stated = await statedEditorGreeting(document, tab);
    return stated?.character === character ? stated.id : null;
}

/**
 * Sets the tab-level editor greeting unless a later move is already stored; moves can arrive out of order and the last
 * one made wins. Read-then-write: the caller must serialize a tab's moves.
 * @param {import('./settings-documents.js').OpenSettingsDocument} document
 * @param {{ session: string, device: string | null }} tab
 * @param {import('./world-info-engine.js').Actor} actor
 * @param {string} character id
 * @param {number} greetingId
 * @param {number} order per-tab move sequence number, increasing
 * @returns {Promise<boolean>} false if a later move already won
 */
export async function showEditorGreeting(document, tab, actor, character, greetingId, order) {
    const was = await statedEditorGreeting(document, tab);
    if (was && was.character === character && was.order >= order) return was.order === order && was.id === greetingId;
    const places = await document.placesOf(tab);
    await document.state(places, CHAR_INFO_GREETING.name, { character, id: greetingId, order }, {
        ...tab, character: null, point: null, actor,
    });
    return true;
}
