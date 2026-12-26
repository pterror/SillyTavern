import { onceStarted } from './new-ui-page.js';

const NOTHING_TO_UNDO = () => {};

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
