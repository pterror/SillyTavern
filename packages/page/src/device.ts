import { uuid } from './uuid.ts';

/** Which of the account's devices this browser is: a random id, its own until it takes another device's. */
export type Device = {
    id(): string;
    /** From now on it is the device `id`. */
    use(id: string): void;
    /** From now on it is a new device. */
    renew(): void;
};

const KEY = 'st:device';

const stored = () => {
    try {
        return localStorage.getItem(KEY);
    } catch {
        return null;
    }
};

export function openDevice(): Device {
    let current: string | null = null;
    const use = (id: string) => {
        current = id;
        try {
            localStorage.setItem(KEY, id);
        } catch {
            // The browser keeps nothing, so it is another device after each reload.
        }
        return id;
    };
    const renew = () => use(uuid());
    // Another tab may have changed what is stored.
    return { id: () => stored() ?? current ?? renew(), use, renew };
}
