/** What drawing and editing texts (`packages/features/texts`) asks of the server. */
import fs from 'node:fs';
import path from 'node:path';
import writeFileAtomic from 'write-file-atomic';
import { allRecoveries } from './backend-asks.js';
import { pointOfReply, tabChat } from './chat-request.js';
import { countWithConnection } from './connection-counts.js';
import { validateFileName } from './endpoints/files.js';
import { macroValuesIn } from './endpoints/macros.js';
import { idIn, settingsContextOf } from './settings-reads.js';
import { clientRelativePath } from './util.js';

/** @typedef {import('@st/server-ui').ViewContext} ViewContext */
/** @typedef {import('@st/texts/protocol').PresetsView} PresetsView */

const MACROS = ['{{user}}', '{{char}}', '{{group}}'];

/** @param {ViewContext} context */
const directoriesOf = context => /** @type {import('./users.js').UserDirectoryList} */ (/** @type {any} */ (context.user.directories));

/** @param {ViewContext} context */
const presetsFile = context => path.join(directoriesOf(context).root, 'editor-presets.json');

/** @type {import('@st/texts/server').TextsPorts} */
export const textsPorts = {
    async names(context, { history, at, character, speaker, persona, user }) {
        const chat = history === undefined && character !== undefined ? null : await tabChat(context, history);
        const { values, about } = await macroValuesIn(directoriesOf(context), {
            chat,
            ...(chat && at !== undefined ? { point: await pointOfReply(chat, { nodeId: at }) } : {}),
            character: idIn(character),
            tab: context,
        }, { speaker, persona, user }, MACROS);
        return { values: Object.fromEntries(MACROS.map((macro, i) => [macro, values[i] || null])), about };
    },

    async count(context, text) {
        const directories = directoriesOf(context);
        const counted = await countWithConnection(directories, await settingsContextOf(directories, { tab: context }), [text]);
        if (counted === null) return null;
        const { basis, messages } = /** @type {{ basis?: string, messages?: { unknownModel?: string } }} */ (counted.tokenizer ?? {});
        return { count: counted.counts[0], estimate: basis === 'unknown' || basis === 'failed' ? messages?.unknownModel ?? '' : null };
    },

    recoveries: allRecoveries,

    async keepImage(context, from, name) {
        const { error, message } = validateFileName(name);
        if (error) throw new Error(message);
        const directories = directoriesOf(context);
        const to = path.join(directories.files, name);
        // Uploads may be on another disk.
        await fs.promises.copyFile(from, to, fs.constants.COPYFILE_EXCL);
        return clientRelativePath(directories.root, to);
    },

    presets: {
        async read(context) {
            let text;
            try {
                text = await fs.promises.readFile(presetsFile(context), 'utf8');
            } catch (error) {
                if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return { presets: [], lists: [] };
                throw error;
            }
            let parsed;
            try {
                parsed = JSON.parse(text);
            } catch {
                throw new Error('The editor presets file is not valid JSON.');
            }
            const { presets, lists } = parsed ?? {};
            return { presets: Array.isArray(presets) ? presets : [], lists: Array.isArray(lists) ? lists : [] };
        },
        write: (context, presets) => writeFileAtomic(presetsFile(context), JSON.stringify(presets, null, 4), 'utf8'),
    },
};
