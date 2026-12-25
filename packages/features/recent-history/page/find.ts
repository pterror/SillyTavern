import type { AppClient } from '@st/page/app';
import { FOUND_VIEW } from '../protocol.ts';
import type { FoundView } from '../protocol.ts';

/** Finds characters and personas, the most fitting first; none if something else was looked for meanwhile. */
export function characterFinder(client: AppClient) {
    const found = client.view<FoundView>(FOUND_VIEW);
    return async (query: string) => {
        await client.send('recentHistory.find', { query });
        const now = found();
        return now == null || now.query !== query ? [] : now.characters;
    };
}
