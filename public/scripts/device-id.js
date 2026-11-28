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

/**
 * Makes this browser the device given: its statements are this browser's from the next request.
 * @param {string} id
 */
export function useDevice(id) {
    inMemory = id;
    try {
        globalThis.localStorage.setItem(DEVICE_KEY, id);
    } catch {
        // Storage refused: the id lasts as long as the page.
    }
}

/**
 * Makes this browser a device no record has yet.
 * @returns {string} its id
 */
export function newDevice() {
    const made = globalThis.crypto.randomUUID();
    useDevice(made);
    return made;
}
