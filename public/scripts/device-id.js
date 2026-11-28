const DEVICE_KEY = 'st:device';

/** @type {string | null} */
let inMemory = null;

/**
 * This browser's device id: a random UUID kept in localStorage, made on the first read. Without storage it lasts as
 * long as the page.
 * @returns {string}
 */
export function deviceId() {
    try {
        const stored = globalThis.localStorage.getItem(DEVICE_KEY);
        if (stored) return stored;
    } catch {
        return inMemory ??= globalThis.crypto.randomUUID();
    }
    const made = inMemory ?? globalThis.crypto.randomUUID();
    inMemory = made;
    try {
        globalThis.localStorage.setItem(DEVICE_KEY, made);
    } catch {
        // Storage refused: the id lasts as long as the page.
    }
    return made;
}
