import type { Tab } from '@st/page/context';
import { PAGE } from '../protocol.ts';

export function nameStylesCompat(openPage: Tab['openPage']) {
    return {
        // Shows the thing's look in the page's tab, opening it; why it couldn't, or null.
        open: async (thing: string): Promise<string | null> => {
            const opened = await openPage(PAGE.id);
            if ('error' in opened) return opened.error;
            const shown = await opened.client.send('nameStyles.open', { thing });
            return shown.ok ? null : shown.error;
        },
    };
}

export type NameStylesCompat = ReturnType<typeof nameStylesCompat>;
