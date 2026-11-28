/** The prefix of the settings that say how the page is shown: which tab, drawer or panel is open, a list's filters. */
export const VIEW_PREFIX = 'view/';

/** @type {Readonly<Record<string, import('./settings-cascade.js').Schema>>} by name prefix, the longest that matches */
const SCHEMAS = Object.freeze({
    [VIEW_PREFIX]: Object.freeze({ editsAt: 'first' }),
    'power_user.play_message_sound': Object.freeze({ default: false }),
    'power_user.play_sound_unfocused': Object.freeze({ default: true }),
});

/**
 * @param {string} name
 * @returns {import('./settings-cascade.js').Schema | undefined}
 */
export function schemaOf(name) {
    let found;
    for (const [prefix, schema] of Object.entries(SCHEMAS)) {
        if (name.startsWith(prefix) && (found === undefined || prefix.length > found[0].length)) found = [prefix, schema];
    }
    return found?.[1];
}
