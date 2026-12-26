import { createEffect, createRoot } from 'solid-js';
import { IN_USE_VIEW } from '../protocol.ts';
import type { InUseView } from '../protocol.ts';
import type { Client } from '@st/page/client';

// Legacy-code access to whom the user plays (as resolved for the tab `client` acts for).
export function personasCompat(client: Client) {
    const view = client.view<InUseView>(IN_USE_VIEW);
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
        nameInUse: (name: string) => client.send('personas.nameUser', { name }),
    };
}

export type PersonasCompat = ReturnType<typeof personasCompat>;
