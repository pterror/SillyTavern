import { newUi, newUiStarted } from './new-ui-page.js';

/**
 * The old page is the body of the window's one chat tab (docs/design/tabs.md, stage 1): a chat opens in that tab,
 * which the server makes when the window has none, and the tab is shown.
 * @param {{ avatar: string } | { group: string }} chat
 * @returns {Promise<boolean>} false when the server refused, which is told
 */
export async function openInChatTab(chat) {
    if (!newUiStarted()) return true;
    const rejected = await newUi().tabs.open(chat);
    if (rejected !== null) toastr.error(rejected);
    return rejected === null;
}
