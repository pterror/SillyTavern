import path from 'node:path';

import { removeLeftFiles } from './bin.js';
import { startDroppedWatch, stopDroppedWatch } from './endpoints/characters.js';
import { cancelAutoSave } from './endpoints/settings.js';
import { forgetCacheSizes } from './endpoints/thumbnails.js';
import { forgetModelLists } from './model-lists.js';
import { openSettingsDocument } from './settings-document.js';
import { setSettingsDocument } from './settings-documents.js';
import { expectUpstreamImport, resumeUpstreamImport, upstreamImportSettled } from './upstream-import.js';
import { admitUserStore, closeUserStore, resumeStoreWork } from './user-stores.js';
import { characterJobs, tabs, ui } from './ui-wiring.js';
import { color } from './util.js';

/**
 * Starts each account's store work: at startup for every account, and for an account created while running.
 * @param {import('./users.js').UserDirectoryList[]} directoriesList
 * @returns {Promise<void>}
 */
export function resumeAccounts(directoriesList) {
    /** @type {Map<string, (imported: Promise<unknown>) => void>} */
    const importing = new Map();
    for (const directories of directoriesList) {
        admitUserStore(directories);
        expectUpstreamImport(directories.root, new Promise(resolve => importing.set(directories.root, resolve)));
    }
    return resumeStoreWork(directoriesList, async (store, directories) => {
        const userDirectories = /** @type {import('./users.js').UserDirectoryList} */ (directories);
        await openSettingsDocument(userDirectories, path.basename(userDirectories.root));
        await removeLeftFiles(store, userDirectories);
        importing.get(directories.root)?.(startDroppedWatch(userDirectories).first
            .then(() => resumeUpstreamImport(store, userDirectories))
            .catch(err => console.error(color.red('[upstream-import] import failed:'), err)));
    }).finally(() => {
        for (const resolve of importing.values()) resolve(Promise.resolve());
    });
}

/**
 * Stops all work for account `handle`, closing its store last. Afterwards the caller owns `directories`.
 * @param {string} handle
 * @param {import('./users.js').UserDirectoryList} directories
 */
export async function closeAccount(handle, directories) {
    cancelAutoSave(handle);
    await stopDroppedWatch(directories);
    await upstreamImportSettled(directories);
    await characterJobs.closeUser({ handle, directories: /** @type {any} */ (directories) });
    await closeUserStore(directories);
    ui.closeUser({ handle, directories: /** @type {any} */ (directories) });
    tabs.closeUser({ handle, directories: /** @type {any} */ (directories) });
    setSettingsDocument(directories, undefined);
    forgetModelLists(directories);
    forgetCacheSizes(directories.root);
}
