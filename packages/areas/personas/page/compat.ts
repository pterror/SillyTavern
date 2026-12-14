import { createEffect, createRoot } from 'solid-js';
import { IN_USE_VIEW, KNOWN_VIEW } from '../protocol.ts';
import type { InUseView, KnownView } from '../protocol.ts';
import type { Client } from '@st/page/client';

// What old code reads of the persona in use, as the tab `client` acts for resolves it, and asks of the personas.
export function personasCompat(client: Client) {
    const view = client.view<InUseView>(IN_USE_VIEW);
    const known = client.view<KnownView>(KNOWN_VIEW);
    // A copy of the view's fields: the view keeps its object as its fields change.
    const inUse = (): InUseView | undefined => {
        const current = view();
        return current === undefined ? undefined : { avatar: current.avatar, name: current.name };
    };
    return {
        // Runs `take` with the persona in use, and again whenever it changes.
        followInUse(take: (inUse: InUseView) => void) {
            createRoot(() => {
                createEffect(inUse, (current) => {
                    if (current !== undefined) take(current);
                });
            });
        },
        // Whether `avatar` is a persona's.
        isPersona: (avatar: string) => known()?.avatars.includes(avatar) ?? false,
        fromCharacter: async (character: string, description: string) =>
            client.send('personas.fromCharacter', { character, description }),
        // Names the persona in use, once it is read, making its image a persona if it isn't one.
        nameInUse: async (name: string) => {
            const avatar = await new Promise<string | null>((resolve) => {
                createRoot((dispose) => {
                    createEffect(inUse, (current) => {
                        if (current === undefined) return;
                        dispose();
                        resolve(current.avatar);
                    });
                });
            });
            if (avatar === null) return { ok: false as const, error: 'No persona is in use to name.' };
            return client.send('personas.name', { avatar, name });
        },
    };
}

export type PersonasCompat = ReturnType<typeof personasCompat>;
