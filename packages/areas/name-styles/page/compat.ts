import type { Client } from '@st/page/client';

export function nameStylesCompat(client: Client) {
    return {
        /** @returns why it didn't open, or null */
        open: async (thing: string): Promise<string | null> => {
            const styleEditor = await client.send('nameStyles.open', { thing });
            return styleEditor.ok ? null : styleEditor.error;
        },
    };
}

export type NameStylesCompat = ReturnType<typeof nameStylesCompat>;
