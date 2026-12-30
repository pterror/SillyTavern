import type { FailedReply } from '@st/chats/page';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { Failed } from '@st/replies/protocol';
import { labelOfBackend } from '@st/settings/protocol';

function whyOf({ why, service: type, status }: Failed): Text {
    const service = labelOfBackend(type) ?? text`the service`;
    const said = why.said as Data;
    switch (why.is) {
        case 'blocked':
            return text`${service} blocked the prompt (${said})`;
        case 'ended':
            return text`${service} stopped it (${said})`;
        case 'length':
            return text`it hit the length limit before any text`;
        case 'empty':
            return text`${service} sent no text`;
        case 'unreachable':
            return text`${service} couldn’t be reached (${said})`;
        case 'broken':
            return text`the connection to ${service} broke off (${said})`;
        case 'error':
            return why.said === null
                ? text`${service} answered with error ${status ?? 0}`
                : text`${service} answered with an error: ${said}`;
        case 'other':
            return text`${said}`;
    }
}

export const failedShown = (failed: Failed): FailedReply => ({
    id: failed.id,
    message: failed.message,
    time: failed.time,
    why: whyOf(failed),
    facts: [
        { label: text`Service`, value: labelOfBackend(failed.service) ?? text`Unknown` },
        ...(failed.model === null ? [] : [{ label: text`Model`, value: text`${failed.model as Data}` }]),
        { label: text`Status`, value: failed.status === null ? text`None` : text`${failed.status}` },
    ],
});
