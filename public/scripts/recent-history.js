import { openChatOwner, reloadCurrentChat, showTabChat } from '../script.js';
import { t } from './i18n.js';
import { fixToastrForDialogs } from './popup.js';
import { timestampToMoment } from './utils.js';

/** @param {{ avatar: string } | { group: string }} owner */
const oldOwnerOf = owner => ('avatar' in owner ? { avatar_url: owner.avatar } : { group_id: owner.group });

/** @type {import('/ui/entry.js').StartOptions['recentHistory']} */
export const recentHistoryOldPage = {
    async show(owner) {
        return await showTabChat(oldOwnerOf(owner)) ? null : t`The message couldn't be shown.`;
    },
    lineDeleted(chat) {
        if (JSON.stringify(oldOwnerOf(chat.owner)) === JSON.stringify(openChatOwner())) void reloadCurrentChat();
    },
    date: value => timestampToMoment(value).format('lll'),
    failed: message => toastr.warning(message),
    dialogsChanged: fixToastrForDialogs,
};
