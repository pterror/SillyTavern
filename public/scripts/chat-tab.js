import { newUi, newUiStarted } from './new-ui-page.js';

/**
 * Opens `chat` in the window's chat tab, which hosts the legacy page (docs/design/tabs.md, stage 1). The server
 * creates the tab if the window has none.
 * @param {{ avatar: string } | { group: string }} chat
 * @param {{ preview?: boolean }} [how] `preview`: true for a plain click, false with a modifier key (`tabs.open`)
 * @returns {Promise<boolean>} false if the server rejected the open; the reason is shown as a toast
 */
export async function openInChatTab(chat, how = {}) {
    if (!newUiStarted()) return true;
    const rejected = await newUi().tabs.open(chat, how);
    if (rejected !== null) toastr.error(rejected);
    return rejected === null;
}
