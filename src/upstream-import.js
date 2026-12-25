import fs from 'node:fs';
import path from 'node:path';

import writeFileAtomic from 'write-file-atomic';

import { parseChatFile } from './chat-header.js';
import { importUpstreamChat } from './upstream-chat.js';
import { newSessionKey } from './chat-engine.js';
import { readReasoningFormat, splitImportedReasoning } from './reply-reasoning.js';
import { normalizeGroupRecord } from './group-id.js';
import { TYPE } from './library-codes.js';
import { connectImported } from './persona-import.js';
import { importGroup } from './upstream-groups.js';
import { importImageFiles } from './image-entities.js';
import { settingsContextOf } from './settings-reads.js';
import { linkedBooks } from './character-links.js';
import { getAtPath } from '../public/scripts/hash-utils.js';

export const UPSTREAM_META = 'upstream_import_pending';
export const UPSTREAM_CHAR_LORE_META = 'upstream_char_lore';
const CHAR_LORE_PATHS = Object.freeze(['world_info_settings.world_info.charLore', 'world_info_settings.charLore']);
const CHAR_LORE_SOURCE = 'settings: world_info.charLore';
export const MAP_FILE = 'upstream-import.json';
const BATCH = 20;
const PAUSE_MS = 10;

/**
 * @typedef {object} UpstreamImportReport
 * @property {{ groups: number, worlds: number, chats: number, groupChats: number, messages: number, backgrounds: number }} imported
 * @property {{ file: string, why: string }[]} present
 * @property {{ file: string, why: string }[]} notImported
 */

/** @type {Map<string, Promise<UpstreamImportReport>>} */
const running = new Map();

/**
 * @param {import('./library-engine.js').LibraryEngine} lib
 */
export async function markUpstreamImportPending(lib) {
    await lib.store.commit([{ kind: 'metaValue', key: UPSTREAM_META, json: 'true' }]);
}

/**
 * @param {import('./library-engine.js').LibraryEngine} lib
 */
export async function upstreamImportPending(lib) {
    const [pending] = await lib.store.meta([UPSTREAM_META]);
    return pending !== null && pending !== undefined;
}

/**
 * Stores upstream `charLore` for `importCharLore`, which runs after characters are imported.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {Record<string, any>} settings upstream settings.json
 */
export async function saveUpstreamCharLore(lib, settings) {
    const charLore = CHAR_LORE_PATHS.map(p => getAtPath(settings, p)).find(Array.isArray);
    if (!charLore || charLore.length === 0) return;
    await lib.store.commit([{ kind: 'metaValue', key: UPSTREAM_CHAR_LORE_META, json: JSON.stringify(charLore) }]);
}

/**
 * @param {import('./user-stores.js').UserStore} store
 * @param {UpstreamImportReport} report
 */
async function importCharLore(store, report) {
    const [charLoreJson] = await store.lib.store.meta([UPSTREAM_CHAR_LORE_META]);
    if (charLoreJson === null || charLoreJson === undefined) return;
    const charLore = JSON.parse(charLoreJson);
    for (const entry of Array.isArray(charLore) ? charLore : []) {
        if (!entry || typeof entry.name !== 'string' || !Array.isArray(entry.extraBooks)) {
            report.notImported.push({ file: CHAR_LORE_SOURCE, why: `not a character's extra books: ${JSON.stringify(entry)}` });
            continue;
        }
        const [character] = await store.lib.ids(TYPE.character, [`${entry.name}.png`]);
        const own = linkedBooks(character === null ? null : await store.lib.character(character));
        /** @type {bigint[]} */
        const known = [];
        for (const book of entry.extraBooks) {
            const found = typeof book === 'string' ? await store.lib.books.find(book, own) : null;
            if (found) known.push(found.id);
            else report.notImported.push({ file: CHAR_LORE_SOURCE, why: `${entry.name}: no book named ${JSON.stringify(book)}` });
        }
        if (known.length === 0) continue;
        if (character === null || await store.lib.extraLinks(character, 'add', known) === null) {
            report.notImported.push({ file: CHAR_LORE_SOURCE, why: `no character with the avatar ${entry.name}.png` });
        }
    }
    await store.lib.store.commit([{ kind: 'metaValue', key: UPSTREAM_CHAR_LORE_META }]);
}

/**
 * @param {import('./user-stores.js').UserStore} store
 * @param {import('./users.js').UserDirectoryList} directories
 * @returns {Promise<UpstreamImportReport | null>}
 */
export async function resumeUpstreamImport(store, directories) {
    if (!(await upstreamImportPending(store.lib))) return null;
    const report = await importUpstreamData(store, directories);
    await store.lib.store.commit([{ kind: 'metaValue', key: UPSTREAM_META }]);
    return report;
}

/**
 * @param {import('./user-stores.js').UserStore} store
 * @param {import('./users.js').UserDirectoryList} directories
 * @returns {Promise<UpstreamImportReport>}
 */
export function importUpstreamData(store, directories) {
    const key = path.resolve(directories.root);
    const prior = running.get(key) ?? Promise.resolve();
    const run = prior.catch(() => {}).then(() => runImport(store, directories));
    running.set(key, run);
    return run.finally(() => {
        if (running.get(key) === run) running.delete(key);
    });
}

/**
 * @param {import('./user-stores.js').UserStore} store
 * @param {import('./users.js').UserDirectoryList} directories
 * @returns {Promise<UpstreamImportReport>}
 */
async function runImport(store, directories) {
    /** @type {UpstreamImportReport} */
    const report = { imported: { groups: 0, worlds: 0, chats: 0, groupChats: 0, messages: 0, backgrounds: 0 }, present: [], notImported: [] };
    const images = await importImageFiles(store.lib, directories);
    report.imported.backgrounds = images.backgrounds;
    report.notImported.push(...images.failed.map(f => ({ file: f.file, why: `not a readable image: ${f.why}` })));
    const mapPath = path.join(directories.root, MAP_FILE);
    const map = readMap(mapPath);
    const actor = { user: store.handle, session: newSessionKey() };
    const rel = (/** @type {string} */ p) => path.relative(directories.root, p).split(path.sep).join('/');
    let done = 0;
    const paced = async () => {
        if (++done % BATCH === 0) await new Promise(resolve => setTimeout(resolve, PAUSE_MS));
    };

    await importWorlds(store, directories, report, actor, paced);
    await importCharLore(store, report);

    /**
     * @param {string} file
     * @param {'chats' | 'groupChats'} kind
     * @param {{ character: bigint } | { history: bigint }} owner a character's chats start with it present; a group's go
     *   into the history it became
     * @param {{ file: string, metadata: Record<string, unknown> }} [groupMetadata] Chat metadata from a pre-1.19.0
     *   group file (see `oldGroupChatMetadata`).
     */
    const importChatFile = async (file, kind, owner, groupMetadata) => {
        const where = rel(file);
        const { name } = path.parse(file);
        if (map.chats[where]) {
            report.present.push({ file: where, why: `imported before, as ${map.chats[where]}` });
            return;
        }
        const parsed = parseChatFile(await fs.promises.readFile(file, 'utf8'));
        if ('error' in parsed) {
            report.notImported.push({ file: where, why: parsed.error });
            return;
        }
        const header = /** @type {Record<string, any> | null} */ (parsed.header);
        const own = header?.chat_metadata;
        const isOwnKept =
            groupMetadata !== undefined &&
            hasContent(own) &&
            JSON.stringify(own) !== JSON.stringify(groupMetadata.metadata);
        const metadata = groupMetadata && !isOwnKept ? groupMetadata.metadata : own;
        const at = await settingsContextOf(
            directories,
            'history' in owner ? { point: { tree: owner.history, at: null } } : owner,
        );
        const messages = splitImportedReasoning(
            /** @type {Record<string, any>[]} */ (parsed.messages),
            readReasoningFormat(directories, at),
        );
        const imported = await importUpstreamChat(store, {
            ...('history' in owner ? { tree: owner.history } : owner),
            header: { ...header, chat_metadata: metadata },
            messages,
            name,
            actor,
        });
        if (!imported.ok) {
            report.notImported.push({ file: where, why: `cannot store chat: ${imported.reason}` });
            return;
        }
        if (!imported.made) {
            report.present.push({ file: where, why: 'all of it is there already' });
            return;
        }
        if (isOwnKept)
            report.notImported.push({
                file: groupMetadata.file,
                why: `metadata of chat "${name}": chat file has its own metadata`,
            });
        map.chats[where] = `b${imported.bookmark}`;
        report.imported[kind]++;
        report.imported.messages += parsed.messages.length;
        if (done % BATCH === 0) await writeMap(mapPath, map, report);
    };

    for (const folder of directoriesIn(directories.chats)) {
        const files = chatFiles(path.join(directories.chats, folder));
        if (!files.length) continue;
        const avatar = `${folder}.png`;
        const [character] = await store.lib.ids(TYPE.character, [avatar]);
        if (character === null) {
            for (const file of files) report.notImported.push({ file: rel(file), why: `no character with the avatar ${avatar}` });
            continue;
        }
        for (const file of files) {
            try {
                await importChatFile(file, 'chats', { character });
            } catch (err) {
                report.notImported.push({ file: rel(file), why: messageOf(err) });
            }
            await paced();
        }
    }

    // After the characters' chats: a chat goes into a history that starts the same, which a group of one can be.
    /** @type {Map<string, string[]>} */
    const groupChats = new Map();
    /** @type {Map<string, Map<string, Record<string, unknown>>>} */
    const groupChatMetadata = new Map();
    /** @type {Map<string, string>} */
    const groupFiles = new Map();
    for (const file of jsonFiles(directories.groups)) {
        const where = rel(file);
        try {
            const { chat_metadata: chatMetadata, past_metadata: pastMetadata, ...group } = normalizeGroupRecord(JSON.parse(await fs.promises.readFile(file, 'utf8')));
            const id = typeof group?.id === 'string' || typeof group?.id === 'number' ? String(group.id) : '';
            if (!id) {
                report.notImported.push({ file: where, why: 'the group has no id' });
                continue;
            }
            group.id = id;
            groupChats.set(id, Array.isArray(group.chats) ? group.chats.map(String) : []);
            groupFiles.set(id, where);
            groupChatMetadata.set(id, oldGroupChatMetadata(group.chat_id, chatMetadata, pastMetadata));
            const { made, warnings } = await importGroup(store, directories, group, { dateAdded: Math.round((await fs.promises.stat(file)).birthtimeMs), actor });
            if (made) report.imported.groups++;
            else report.present.push({ file: where, why: `group ${id} is in the store already` });
            report.notImported.push(...warnings.map(why => ({ file: where, why })));
        } catch (err) {
            report.notImported.push({ file: where, why: `unreadable group file: ${messageOf(err)}` });
        }
        await paced();
    }

    for (const owner of await connectImported(store)) report.notImported.push({ file: 'settings: persona connections', why: `${owner} isn't in the library` });

    /** @type {Map<string, string>} */
    const chatGroup = new Map();
    for (const [group, ids] of groupChats) for (const id of ids) chatGroup.set(id, group);
    for (const file of chatFiles(directories.groupChats)) {
        const id = path.parse(file).name;
        const group = chatGroup.get(id);
        try {
            const [history] = group === undefined ? [null] : await store.lib.ids(TYPE.history, [group]);
            if (group === undefined || history === null) {
                report.notImported.push({ file: rel(file), why: group === undefined ? 'no group lists this chat' : `group ${group} isn't in the store` });
                continue;
            }
            const metadata = groupChatMetadata.get(group)?.get(id);
            groupChatMetadata.get(group)?.delete(id);
            await importChatFile(file, 'groupChats', { history }, metadata && { file: /** @type {string} */ (groupFiles.get(group)), metadata });
        } catch (err) {
            report.notImported.push({ file: rel(file), why: messageOf(err) });
        }
        await paced();
    }
    for (const [group, left] of groupChatMetadata) {
        const listed = new Set(groupChats.get(group));
        for (const id of left.keys()) {
            report.notImported.push({ file: /** @type {string} */ (groupFiles.get(group)), why: `metadata of chat "${id}": ${listed.has(id) ? 'no chat file' : 'chat not listed in group'}` });
        }
    }

    await writeMap(mapPath, map, report);
    const { groups, worlds, chats, groupChats: gc, messages, backgrounds, personas } = report.imported;
    if (groups + worlds + chats + gc + backgrounds + personas > 0 || report.notImported.length) {
        console.info(`[upstream-import] ${directories.root}: imported ${groups} group(s), ${worlds} book(s), ${chats} chat(s) and ${gc} group chat(s), ${messages} message(s), ${backgrounds} background(s) and ${personas} persona image(s); ${report.present.length} file(s) already in the store.`);
    }
    if (report.notImported.length) {
        console.warn(`[upstream-import] ${report.notImported.length} file(s) were NOT imported:\n${report.notImported.map(n => `  ${n.file}: ${n.why}`).join('\n')}`);
    }
    return report;
}

/**
 * @param {import('./user-stores.js').UserStore} store
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {UpstreamImportReport} report
 * @param {import('./world-info-engine.js').Actor} actor
 * @param {() => Promise<void>} paced
 */
async function importWorlds(store, directories, report, actor, paced) {
    for (const file of jsonFiles(directories.worlds)) {
        const where = path.relative(directories.root, file).split(path.sep).join('/');
        const name = path.parse(file).name;
        try {
            const content = JSON.parse(await fs.promises.readFile(file, 'utf8'));
            if (!content || typeof content !== 'object' || !('entries' in content)) {
                report.notImported.push({ file: where, why: 'not a World Info book (no entries)' });
            } else if (await store.lib.books.find(name) !== null) {
                report.present.push({ file: where, why: `a book named "${name}" is in the store already` });
            } else {
                await store.lib.books.create(name, content, actor);
                report.imported.worlds++;
            }
        } catch (err) {
            report.notImported.push({ file: where, why: `unreadable book file: ${messageOf(err)}` });
        }
        await paced();
    }
}

/**
 * @param {import('./user-stores.js').UserStore} store
 * @param {import('./users.js').UserDirectoryList} directories
 * @returns {Promise<UpstreamImportReport>}
 */
export async function importUpstreamWorlds(store, directories) {
    /** @type {UpstreamImportReport} */
    const report = { imported: { groups: 0, worlds: 0, chats: 0, groupChats: 0, messages: 0, backgrounds: 0 }, present: [], notImported: [] };
    await importWorlds(store, directories, report, { user: store.handle, session: newSessionKey() }, async () => {});
    if (report.imported.worlds > 0) console.info(`[upstream-import] ${directories.root}: imported ${report.imported.worlds} book(s) before the settings.`);
    if (report.notImported.length) console.warn(`[upstream-import] ${report.notImported.length} book file(s) were NOT imported:\n${report.notImported.map(n => `  ${n.file}: ${n.why}`).join('\n')}`);
    return report;
}

/**
 * @param {string} root
 * @returns {Map<string, string[]>}
 */
export function importedChatBookmarks(root) {
    /** @type {Map<string, string[]>} */
    const out = new Map();
    for (const [file, bookmark] of Object.entries(readMap(path.join(root, MAP_FILE)).chats)) {
        const id = path.basename(file).replace(/\.jsonl$/i, '');
        const list = out.get(id);
        if (list) list.push(bookmark);
        else out.set(id, [bookmark]);
    }
    return out;
}

/**
 * @param {string} mapPath
 * @returns {{ chats: Record<string, string> }}
 */
function readMap(mapPath) {
    try {
        const importMap = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
        if (importMap && typeof importMap.chats === 'object' && importMap.chats !== null) return { chats: importMap.chats };
    } catch {
        // Missing or invalid map: start empty.
    }
    return { chats: {} };
}

/**
 * @param {string} mapPath
 * @param {{ chats: Record<string, string> }} map
 * @param {UpstreamImportReport} report
 */
async function writeMap(mapPath, map, report) {
    await writeFileAtomic(mapPath, JSON.stringify({ chats: map.chats, notImported: report.notImported }, null, 4));
}

/** @param {string} dir */
function jsonFiles(dir) {
    return filesIn(dir).filter(f => f.toLowerCase().endsWith('.json'));
}

/** @param {string} dir */
function chatFiles(dir) {
    return filesIn(dir).filter(f => f.toLowerCase().endsWith('.jsonl'));
}

/** @param {string} dir */
function filesIn(dir) {
    try {
        return fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isFile()).map(d => path.join(dir, d.name)).sort();
    } catch {
        return [];
    }
}

/** @param {string} dir */
function directoriesIn(dir) {
    try {
        return fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort();
    } catch {
        return [];
    }
}

/**
 * Before 1.19.0 (SillyTavern#4805) upstream kept group chat metadata in the group file: the current chat's as
 * `chat_metadata`, others' by chat id in `past_metadata`.
 * @param {unknown} chatId
 * @param {unknown} chatMetadata
 * @param {unknown} pastMetadata
 * @returns {Map<string, Record<string, unknown>>} non-empty metadata by chat id
 */
function oldGroupChatMetadata(chatId, chatMetadata, pastMetadata) {
    /** @type {Map<string, Record<string, unknown>>} */
    const out = new Map();
    if (pastMetadata && typeof pastMetadata === 'object') {
        for (const [id, metadata] of Object.entries(pastMetadata)) if (hasContent(metadata)) out.set(id, metadata);
    }
    if (hasContent(chatMetadata) && (typeof chatId === 'string' || typeof chatId === 'number')) out.set(String(chatId), chatMetadata);
    return out;
}

/**
 * @param {unknown} metadata
 * @returns {metadata is Record<string, unknown>}
 */
function hasContent(metadata) {
    return typeof metadata === 'object' && metadata !== null && !Array.isArray(metadata) && Object.keys(metadata).length > 0;
}

/** @param {unknown} err */
function messageOf(err) {
    return err instanceof Error ? err.message : String(err);
}

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @returns {Promise<void>} resolves when no upstream import is running for `directories`
 */
export async function upstreamImportSettled(directories) {
    await running.get(path.resolve(directories.root))?.catch(() => {});
}

/** @type {Map<string, Promise<void>>} account root -> pending upstream import */
const expected = new Map();

/**
 * Registers a pending upstream import (`resumeUpstreamImport`) for `root`; `done` settles when it finishes, is
 * skipped, or fails.
 * @param {string} root
 * @param {Promise<unknown>} done
 */
export function expectUpstreamImport(root, done) {
    expected.set(path.resolve(root), done.then(() => {}, () => {}));
}

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @returns {Promise<void>} resolves after the pending upstream import settles, so dependents (upstream itemized
 *   prompts) find the imported chats
 */
export async function upstreamDataImported(directories) {
    await expected.get(path.resolve(directories.root));
}
