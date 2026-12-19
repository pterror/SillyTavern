import { newUi, onceStarted } from './new-ui-page.js';

const NOTHING_TO_UNDO = () => {};

/**
 * Deferred until the new UI starts if called earlier.
 * @param {string} scope
 * @param {import('@st/protocol/name-styles').NameStyles} nameStyles
 */
export function setNameStyles(scope, nameStyles) {
    onceStarted(page => {
        page.names.set(scope, nameStyles);
        return NOTHING_TO_UNDO;
    });
}

/**
 * Deferred until the new UI starts if called earlier.
 * @param {string} scope
 * @param {import('@st/protocol/name-styles').NameStyles} nameStyles
 */
export function addNameStyles(scope, nameStyles) {
    onceStarted(page => {
        page.names.add(scope, nameStyles);
        return NOTHING_TO_UNDO;
    });
}

/**
 * Renders a name via `newUi().names`; a plain text node when `thing` is empty.
 * @param {string | null | undefined} thing
 * @param {string} text
 * @param {{ picture?: string | null, selected?: boolean }} [options]
 * @returns {HTMLElement | Text}
 */
function nameNode(thing, text, options = {}) {
    if (typeof thing !== 'string' || thing === '') return document.createTextNode(text);
    return newUi().names.element({ thing, text, labelKind: 'name' }, options);
}

/**
 * @param {JQuery<HTMLElement> | Element} target
 * @param {string | null | undefined} thing
 * @param {string} text
 * @param {{ picture?: string | null, selected?: boolean }} [options]
 */
export function drawName(target, thing, text, options = {}) {
    const element = target instanceof Element ? target : target.get(0);
    element?.replaceChildren(nameNode(thing, text, options));
}
