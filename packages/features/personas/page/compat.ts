import { createEffect, createRoot } from 'solid-js';
import { IN_USE_VIEW, KNOWN_VIEW } from '../protocol.ts';
import type { InUseView, KnownView } from '../protocol.ts';
import type { Client } from '@st/page/client';

/** Asks a route of the server's. */
type Post = (path: string, body: unknown) => Promise<{ ok: true; value: unknown } | { ok: false; error: string }>;

// Legacy-code access to whom the user plays (as resolved for the tab `client` acts for) and persona actions.
export function personasCompat(client: Client, post: Post) {
    const view = client.view<InUseView>(IN_USE_VIEW);
    const known = client.view<KnownView>(KNOWN_VIEW);
    // Copies the fields: the view mutates its object in place, so the effect needs a new value to see a change.
    const inUse = (): InUseView | undefined => {
        const current = view();
        return current === undefined ? undefined : { ...current };
    };
    return {
        // Calls `take` with whom the user plays now and on every change.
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
        // Renames whom the user plays, once `inUse` has loaded; for a user who plays nobody, makes a persona to play.
        nameInUse: async (name: string) => {
            const played = await new Promise<InUseView>((resolve) => {
                createRoot((dispose) => {
                    createEffect(inUse, (current) => {
                        if (current === undefined) return;
                        dispose();
                        resolve(current);
                    });
                });
            });
            if (played.character !== null && !played.missing)
                return post('/api/characters/rename', { character: played.character, new_name: name });
            const made = await post('/api/characters/create', { ch_name: name, list: 'personas' });
            if (!made.ok) return made;
            const { character } = made.value as { character: string };
            return client.send('personas.use', { character });
        },
    };
}

export type PersonasCompat = ReturnType<typeof personasCompat>;
