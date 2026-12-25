import { timestampToMoment } from './utils.js';

/** @type {import('/ui/entry.js').StartOptions['recentHistory']} */
export const recentHistoryOldPage = {
    date: value => timestampToMoment(value).format('lll'),
    failed: message => toastr.warning(message),
};
