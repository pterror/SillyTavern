import { createEffect, createRoot } from 'solid-js';
import { IN_USE_VIEW, KNOWN_VIEW } from '../protocol.ts';
import type { InUseView, KnownView } from '../protocol.ts';
import type { Client } from '@st/page/client';

// Legacy-code access to the persona in use (as resolved for the tab `client` acts for) and persona actions.
export function personasCompat(client: Client) {
    const view = client.view<InUseView>(IN_USE_VIEW);
    const known = client.view<KnownView>(KNOWN_VIEW);
    // Copies the fields: the view mutates its object in place, so the effect needs a new value to see a change.
    const inUse = (): InUseView | undefined => {
        const current = view();
        return current === undefined ? undefined : { avatar: current.avatar, name: current.name };
    };
    return {
        // Calls `take` with the persona in use now and on every change.
        followInUse(take: (inUse: InUseView) => void) {
            createRoot(() => {
                createEffect(inUse, (current) => {
                    if (current !== undefined) take(current);
                });
            });
        },
        isPersona: (avatar: string) => known()?.avatars.includes(avatar) ?? false,
        fromCharacter: async (character: string, description: string) =>
            client.send('personas.fromCharacter', { character, description }),
        // Renames the persona in use once `inUse` has loaded; makes its image a persona if it isn't one.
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
