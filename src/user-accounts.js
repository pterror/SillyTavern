import path from 'node:path';

import { dropStoppedRuns, startDroppedWatch, stopDroppedWatch } from './endpoints/characters.js';
import { cancelAutoSave } from './endpoints/settings.js';
import { forgetCacheSizes } from './endpoints/thumbnails.js';
import { forgetChatLinks } from './chat-links.js';
import { forgetModelLists } from './model-lists.js';
import { openSettingsDocument } from './settings-document.js';
import { setSettingsDocument } from './settings-documents.js';
import { resumeUpstreamImport, upstreamImportSettled } from './upstream-import.js';
import { admitUserStore, closeUserStore, resumeStoreWork } from './user-stores.js';
import { ui } from './ui-wiring.js';
import { color } from './util.js';

/**
 * Starts the work each account's store runs while the server serves it: at startup for every account, and for an
 * account made while the server runs, over whatever its folder already holds.
 * @param {import('./users.js').UserDirectoryList[]} directoriesList
 * @returns {Promise<void>}
 */
export function resumeAccounts(directoriesList) {
    for (const directories of directoriesList) admitUserStore(directories);
    return resumeStoreWork(directoriesList, async (store, directories) => {
        const userDirectories = /** @type {import('./users.js').UserDirectoryList} */ (directories);
        await openSettingsDocument(userDirectories, path.basename(userDirectories.root));
        await dropStoppedRuns(store.lib);
        startDroppedWatch(userDirectories).first
            .then(() => resumeUpstreamImport(store, userDirectories))
            .catch(err => console.error(color.red('[upstream-import] Importing the upstream data failed:'), err));
    });
}

/**
 * Stops everything the server holds or runs for an account, its store last; its folder is then the caller's.
 * @param {string} handle
 * @param {import('./users.js').UserDirectoryList} directories
 */
export async function closeAccount(handle, directories) {
    cancelAutoSave(handle);
    await stopDroppedWatch(directories);
    await upstreamImportSettled(directories);
    await closeUserStore(directories);
    ui.closeUser({ handle, directories: /** @type {any} */ (directories) });
    forgetChatLinks(directories.root);
    setSettingsDocument(directories, undefined);
    forgetModelLists(directories);
    forgetCacheSizes(directories.root);
}
