export { SERVER_OWNED } from '/ui/entry.js';

/** @typedef {Parameters<import('/ui/entry.js').NewUi['commands']['attachActions']>[1]} FocusActions */

/** @type {import('/ui/entry.js').NewUi | null} */
let started = null;

/** @typedef {Parameters<import('/ui/entry.js').NewUi['commands']['register']>} Registration */

/** @type {{ attach: (page: import('/ui/entry.js').NewUi) => () => void, detach?: () => void, detached: boolean }[]} */
let waiting = [];

/**
 * Runs `attach` now if the new UI has started, else when `setNewUi` is called.
 * @param {(page: import('/ui/entry.js').NewUi) => () => void} attach
 * @returns {() => void} Detaches, or cancels the pending attach.
 */
export function onceStarted(attach) {
    if (started) return attach(started);
    const entry = { attach, detached: false };
    waiting.push(entry);
    return () => {
        entry.detached = true;
        entry.detach?.();
    };
}

/**
 * @param {import('/ui/entry.js').NewUi} page
 */
export function setNewUi(page) {
    started = page;
    for (const each of waiting) {
        if (!each.detached) each.detach = each.attach(page);
    }
    waiting = [];
}

export const newUiStarted = () => started !== null;

export function newUi() {
    if (!started) throw new Error('The page has not finished loading.');
    return started;
}

/**
 * `commands.attachActions` (Confirm, Cancel, Next, Previous, Activate), deferred until the new UI starts.
 * @param {Element} element
 * @param {FocusActions} actions
 * @returns {() => void} Detaches the actions.
 */
export function attachActions(element, actions) {
    return onceStarted(page => page.commands.attachActions(element, actions));
}

/**
 * `commands.register`, deferred until the new UI starts. `make` runs then, so its labels can be translated.
 * @param {() => Registration[0]} make
 * @param {Registration[1]} [placement]
 * @returns {() => void} Unregisters the commands.
 */
export function registerCommands(make, placement) {
    return onceStarted(page => page.commands.register(make(), placement));
}
