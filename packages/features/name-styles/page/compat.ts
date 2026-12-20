import type { AppClient } from '@st/page/app';
import { PAGE } from '../protocol.ts';

// `openPage`: the composition root's `tabs.openPage`.
export function nameStylesCompat(openPage: (page: string) => Promise<{ client: AppClient } | { error: string }>) {
    return {
        // Opens the page's tab on the thing's style. Returns a failure reason, or null.
        open: async (thing: string): Promise<string | null> => {
            const opened = await openPage(PAGE.id);
            if ('error' in opened) return opened.error;
            const shown = await opened.client.send('nameStyles.open', { thing });
            return shown.ok ? null : shown.error;
        },
    };
}

export type NameStylesCompat = ReturnType<typeof nameStylesCompat>;
