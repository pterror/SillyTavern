import { text } from '@st/protocol/text';
import type { AppNotices, Notice } from './app-api.ts';
import type { Refusal } from './connection.ts';
import type { SessionOptions } from './session.ts';

// A connection lost for less isn't worth a word: what is done meanwhile is sent once it is back.
const UNNOTICED_MS = 10_000;

/** Says that the server can't be reached, and why where that is known, until it can. */
export function connectionNotices(
    notices: AppNotices,
    reload: () => void,
): Pick<SessionOptions, 'opened' | 'lost' | 'refused'> {
    let said: { reason: Refusal | 'lost'; close: () => void } | null = null;
    let soon: ReturnType<typeof setTimeout> | null = null;
    const say = (reason: Refusal | 'lost', notice: Pick<Notice, 'text' | 'action'>) => {
        if (said?.reason === reason) return;
        said?.close();
        said = { reason, close: notices.show({ tone: 'warning', lasting: true, ...notice }) };
    };
    return {
        opened() {
            if (soon !== null) clearTimeout(soon);
            soon = null;
            said?.close();
            said = null;
        },
        lost(retry) {
            soon ??= setTimeout(() => {
                if (said !== null) return;
                const action = { label: text`Try now`, onPress: retry };
                say('lost', { text: text`Not connected to the server. Trying again…`, action });
            }, UNNOTICED_MS);
        },
        refused(reason) {
            switch (reason) {
                case 'login': {
                    const action = { label: text`Reload`, onPress: reload };
                    say(reason, { text: text`You’re logged out. Reload the page to log in.`, action });
                    break;
                }
                case 'upgrade':
                    say(reason, {
                        text: text`The proxy in front of the server blocks WebSocket connections. Set it to pass on the “Upgrade” header (see docs/proxy.md).`,
                    });
                    break;
                case 'host':
                    say(reason, {
                        text: text`The proxy in front of the server changes the page’s address. Set it to pass on the “Host” header (see docs/proxy.md).`,
                    });
                    break;
            }
        },
    };
}
