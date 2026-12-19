import { randomUuid } from './random-uuid.js';

const DEVICE_KEY = 'st:device';

/** @type {string | null} */
let inMemory = null;

/**
 * Random UUID stored in localStorage under DEVICE_KEY, created on first call. Falls back to an in-memory id
 * when localStorage is unavailable.
 * @returns {string}
 */
export function deviceId() {
    try {
        const stored = globalThis.localStorage.getItem(DEVICE_KEY);
        if (stored) return stored;
    } catch {
        return inMemory ??= randomUuid();
    }
    const made = inMemory ?? randomUuid();
    inMemory = made;
    try {
        globalThis.localStorage.setItem(DEVICE_KEY, made);
    } catch {
        // localStorage unavailable; keep the in-memory id.
    }
    return made;
}

/**
 * Sets the device id; subsequent requests carry `id`.
 * @param {string} id
 */
export function useDevice(id) {
    inMemory = id;
    try {
        globalThis.localStorage.setItem(DEVICE_KEY, id);
    } catch {
        // localStorage unavailable; keep the in-memory id.
    }
}

/**
 * Switches to a newly generated device id.
 * @returns {string} the new id
 */
export function newDevice() {
    const made = randomUuid();
    useDevice(made);
    return made;
}
