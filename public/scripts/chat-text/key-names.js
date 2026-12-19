import { isMac } from '../../live-editor-lib.js';
import { newUi, newUiStarted } from '../new-ui-page.js';

/**
 * @param {string} id command id
 * @returns {string | undefined} the first binding in this platform's display form; undefined if unbound or before
 *   newUiStarted()
 */
export function displayedKeysOf(id) {
    return newUiStarted() ? newUi().commands.displayedKeys(id) : undefined;
}

const ARIA_MODIFIERS = new Map([['alt', 'Alt'], ['shift', 'Shift'], ['ctrl', 'Control'], ['control', 'Control'], ['meta', 'Meta'], ['cmd', 'Meta']]);

/**
 * @param {string} id command id
 * @returns {string | undefined} the first binding in `aria-keyshortcuts` form, e.g. `Control+Alt+V`; undefined if
 *   unbound, a multi-step chord, or before newUiStarted()
 */
export function ariaShortcut(id) {
    if (!newUiStarted()) return undefined;
    const binding = newUi().commands.all().find(command => command.id === id)?.keys?.[0];
    if (!binding || binding.trim().includes(' ')) return undefined;
    return binding.split('+').map(part => {
        const name = part.trim().toLowerCase();
        if (name === '$mod') return isMac ? 'Meta' : 'Control';
        return ARIA_MODIFIERS.get(name) ?? (name.length === 1 ? name.toUpperCase() : name[0].toUpperCase() + name.slice(1));
    }).join('+');
}
