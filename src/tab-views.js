import { resolveSettingsFor } from './settings-reads.js';
import { singlesOf } from './settings-cascade.js';
import { read } from '../packages/areas/settings/setting.js';
import { GREETING } from './settings.js';
import { CHAR_INFO_GREETING } from '../public/scripts/settings.js';

/** Stated at a character's level: the greeting its character info shows, `SelectedGreeting`. */

/**
 * The greeting a character's info shows, as stated: its id, and the tab whose move showed it with the move's order
 * among that tab's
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
 * @param {import('./settings-reads.js').SettingsContext} settingsContext the tab's, with the character's places
 * @returns {number | null} the id of the greeting the character's info shows
 */
export function selectedGreeting(directories, settingsContext) {
    return selectedGreetingOf(read(GREETING, resolveSettingsFor(directories, settingsContext, [GREETING.name]))?.value)?.id ?? null;
}

/**
 * States at the character's level the greeting its info shows, unless a later move of the same tab's is stated
 * already: a tab's moves may reach the server in any order, and the last made is the one shown
 * @param {import('./settings-documents.js').OpenSettingsDocument} document
 * @param {import('./world-info-engine.js').Actor & { session: string }} actor the tab's
 * @param {string} avatar
 * @param {number} greetingId
 * @param {number} order the move's place among the tab's moves, increasing
 * @returns {Promise<boolean>} whether it is kept: false when a later move is
 */
export async function showGreeting(document, actor, avatar, greetingId, order) {
    let kept = true;
    await document.writeLevel(`character:${avatar}`, {
        set: { [GREETING.name]: { id: greetingId, order, session: actor.session } },
        unless: (statements) => {
            const was = selectedGreetingOf(read(GREETING, singlesOf({ statements })));
            if (!was || was.session !== actor.session || was.order < order) return false;
            kept = was.order === order && was.id === greetingId;
            return true;
        },
    });
    return kept;
}

/**
 * The greeting a tab's character editor pages to, as the tab last stated it: its character, its id, and the move's
 * order among the tab's
 * @typedef {{ avatar: string, id: number, order: number }} EditorGreeting
 */

/**
 * @param {unknown} value
 * @returns {EditorGreeting | null}
 */
function editorGreetingOf(value) {
    const v = /** @type {any} */ (value);
    if (!v || typeof v.avatar !== 'string' || !Number.isInteger(v.id) || !Number.isSafeInteger(v.order)) return null;
    return { avatar: v.avatar, id: v.id, order: v.order };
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
 * @param {string} avatar the character the tab edits: a greeting stated for another (the tab edited it before) is none
 * @returns {Promise<number | null>} the id of the greeting the tab's character editor pages to
 */
export async function editorGreeting(document, tab, avatar) {
    const stated = await statedEditorGreeting(document, tab);
    return stated?.avatar === avatar ? stated.id : null;
}

/**
 * States at the tab's level the greeting its character editor pages to, unless a later move of the tab's is stated
 * already: the moves may reach the server in any order, and the last made is the one shown. The caller runs the tab's
 * moves one at a time, as this reads the latest before it states.
 * @param {import('./settings-documents.js').OpenSettingsDocument} document
 * @param {{ session: string, device: string | null }} tab
 * @param {import('./world-info-engine.js').Actor} actor
 * @param {string} avatar
 * @param {number} greetingId
 * @param {number} order the move's place among the tab's moves, increasing
 * @returns {Promise<boolean>} whether it is kept: false when a later move is
 */
export async function showEditorGreeting(document, tab, actor, avatar, greetingId, order) {
    const was = await statedEditorGreeting(document, tab);
    if (was && was.avatar === avatar && was.order >= order) return was.order === order && was.id === greetingId;
    const places = await document.placesOf(tab);
    await document.state(places, CHAR_INFO_GREETING.name, { avatar, id: greetingId, order }, {
        ...tab, avatar: null, groupId: null, line: null, actor,
    });
    return true;
}
