import type { Client } from '@st/page/client';

// Legacy-code access to the name of whom the user plays (as resolved for the tab `client` acts for).
export function personasCompat(client: Client) {
    return { nameInUse: (name: string) => client.send('personas.nameUser', { name }) };
}
