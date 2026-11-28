import { SHOWN_GREETING, SHOWN_GREETING_FIELD, writePlace } from './settings-places.js';
import { resolveSettingsFor } from './settings-reads.js';

/** On a tab's view, followed by an avatar: where the shown greeting was kept before it was a statement. */
export const SELECTED_GREETING_FIELD = SHOWN_GREETING_FIELD;

/**
 * The greeting a tab's character info shows for a character, as stated: its id, and the order of the move that showed
 * it
 * @typedef {{ id: number, order: number }} SelectedGreeting
 */

/**
 * @param {string} avatar
 * @returns {string} the setting that says which greeting the tab's character info shows for the character
 */
export function shownGreetingSetting(avatar) {
    return `${SHOWN_GREETING}${avatar}`;
}

/**
 * @param {unknown} value
 * @returns {SelectedGreeting | null}
 */
function selectedGreetingOf(value) {
    const v = /** @type {any} */ (value);
    return v && Number.isInteger(v.id) && Number.isSafeInteger(v.order) ? { id: v.id, order: v.order } : null;
}

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./settings-reads.js').SettingsContext} settingsContext the tab's
 * @param {string} avatar
 * @returns {number | null} the id of the greeting the tab's character info shows for the character
 */
export function selectedGreeting(directories, settingsContext, avatar) {
    const name = shownGreetingSetting(avatar);
    return selectedGreetingOf(resolveSettingsFor(directories, settingsContext, [name])[name]?.value)?.id ?? null;
}

/**
 * States at the tab the greeting its character info shows, unless a later move of the tab's is stated already: the
 * tab's moves may reach the server in any order, and the last made is the one shown
 * @param {import('./settings-places.js').Stores} stores
 * @param {import('./world-info-engine.js').Actor & { session: string }} actor the tab's
 * @param {string} avatar
 * @param {number} greetingId
 * @param {number} order the move's place among the tab's moves, increasing
 * @returns {Promise<boolean>} whether it is kept: false when a later move is
 */
export async function showGreeting(stores, actor, avatar, greetingId, order) {
    const name = shownGreetingSetting(avatar);
    let kept = true;
    await writePlace(stores, { level: 'tab', id: actor.session }, {
        set: { [name]: { id: greetingId, order } },
        unless: (statements) => {
            const was = selectedGreetingOf(statements.overrides?.[name]);
            if (!was || was.order < order) return false;
            kept = was.order === order && was.id === greetingId;
            return true;
        },
    }, { actor });
    return kept;
}
