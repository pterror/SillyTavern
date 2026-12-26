import { createSignal } from 'solid-js';
import type { Accessor } from 'solid-js';
import type { NoticeProps } from '@st/kit/host';
import { isText, text, textString } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import type { AppNotices, Notice } from './app-api.ts';

export type { AppNotices, Notice } from './app-api.ts';

const SEEN_MS = 4000;
// A failure is read, and an action decided on.
const READ_MS = 10_000;

/** The window's notices, and `shown`: those to draw now, the newest last. */
export function createNotices(): { notices: AppNotices; shown: Accessor<readonly NoticeProps[]> } {
    const [shown, setShown] = createSignal<readonly NoticeProps[]>([]);
    const show = (asked: Notice) => {
        const { tone, action, lasting = false } = asked;
        const close = () => void setShown((now) => now.filter((each) => each !== notice));
        const isBrief = action === undefined && (tone === 'ok' || tone === 'info');
        const notice: NoticeProps = {
            tone,
            get text() {
                return asked.text;
            },
            action: action && {
                label: action.label,
                onPress: async () => {
                    await action.onPress();
                    if (!lasting) notice.onClose();
                },
            },
            forMs: lasting ? null : isBrief ? SEEN_MS : READ_MS,
            onClose: () => {
                close();
                asked.onClose?.();
            },
        };
        const said = textString(asked.text);
        setShown((now) => [...now.filter((each) => textString(each.text) !== said), notice]);
        return close;
    };
    return {
        shown,
        notices: {
            show,
            failed: (why) => void show({ tone: 'error', text: isText(why) ? why : text`${why as Data}` }),
        },
    };
}
