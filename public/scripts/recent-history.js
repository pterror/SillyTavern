import { openChatAt } from '../script.js';
import { t } from './i18n.js';
import { fixToastrForDialogs } from './popup.js';
import { timestampToMoment } from './utils.js';

/** @type {import('/ui/entry.js').StartOptions['recentHistory']} */
export const recentHistoryOldPage = {
    async go(chat, nodeId) {
        const owner = 'avatar' in chat.owner ? { avatar_url: chat.owner.avatar } : { group_id: chat.owner.group };
        return await openChatAt(owner, nodeId) ? null : t`The message couldn't be shown.`;
    },
    date: value => timestampToMoment(value).format('lll'),
    failed: message => toastr.warning(message),
    dialogsChanged: fixToastrForDialogs,
};
