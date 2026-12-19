import { readSettingsFor } from './settings-reads.js';
import { resolveTextGenBackend } from './textgen-backend-resolve.js';
import { apiOf, chatModelOf, chatSourceOf, connectionFor, koboldApiOf } from './connection.js';
import { read } from '../packages/areas/settings/setting.js';
import { CONNECTION_HORDE_MODELS } from '../public/scripts/settings.js';
import { describeTokenizer, tokenizerResponseWarnings } from './tokenizer-resolve.js';
import { tokenizerIdOf } from './tokenizer-ids.js';
import { openTokenizer } from './endpoints/tokenizers-current.js';

/**
 * The tokenizer state of a kind of connection, as its stored settings make it.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./settings-reads.js').SettingsContext} settingsContext
 * @param {string} [api] The kind of connection; the chosen one's when not given.
 * @param {{ model?: string|null }} [overrides] The chat completion model a prompt was built for.
 * @returns {import('./tokenizer-resolve.js').TokenizerState|null}
 */
export function tokenizerStateFor(directories, settingsContext, api = undefined, { model } = {}) {
    const { power_user: powerUser = {} } = readSettingsFor(directories, settingsContext, ['power_user']);
    const connection = connectionFor(directories, settingsContext);
    const kind = api ?? apiOf(connection);
    const tokenizerSetting = tokenizerIdOf(powerUser.tokenizer);
    switch (kind) {
        case 'textgenerationwebui': {
            const backend = resolveTextGenBackend(directories, settingsContext);
            return { api: kind, type: backend.type, url: backend.serverUrl, model: backend.model ?? '', tokenizerSetting, secretId: backend.secretId };
        }
        case 'kobold':
            return { api: kind, url: koboldApiOf(connection), model: '', tokenizerSetting };
        case 'novel':
            return { api: kind, model: connection.model, tokenizerSetting };
        case 'koboldhorde': {
            const hordeModels = read(CONNECTION_HORDE_MODELS, connection.values);
            return { api: kind, hordeModels: Array.isArray(hordeModels) ? hordeModels : [], tokenizerSetting };
        }
        case 'openai': {
            const source = chatSourceOf(connection);
            const chosen = model !== undefined ? model : chatModelOf(connection);
            return { api: kind, source, url: source === 'custom' ? connection.url : undefined, model: chosen ?? '', tokenizerSetting };
        }
        default:
            return null;
    }
}

/**
 * What tells one tokenizer's counts from another's: the tokenizer's identity, the model file and build for llama.cpp
 * @param {import('./tokenizer-resolve.js').TokenizerState} state
 * @param {{ resolved: import('./tokenizer-resolve.js').ResolvedTokenizer, outcome: import('./tokenizer-resolve.js').TokenizerOutcome, identity: () => Promise<string | null> }} opened
 * @returns {Promise<string>}
 */
export async function countingKey(state, opened) {
    return (await opened.identity()) ?? describeTokenizer(state, opened.resolved, opened.outcome).key;
}

/**
 * Texts counted as a connection counts them: a chat completion's as one message each, another's as text.
 * @param {import('./token-count-store.js').StoredCounter} counter
 * @param {import('./tokenizer-resolve.js').TokenizerState} state
 * @param {string[]} texts
 * @returns {Promise<number[]>}
 */
export function countTextsWith(counter, state, texts) {
    return Promise.all(texts.map(text => (typeof text !== 'string' || text.length === 0
        ? 0
        : state.api === 'openai' ? counter.countChatMessage([{ content: text }]) : counter.countText(text))));
}

/**
 * Texts counted as the chosen connection counts them: a chat completion's as one message each, another's as text.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./settings-reads.js').SettingsContext} settingsContext
 * @param {string[]} texts
 * @returns {Promise<{ counts: number[], tokenizer: object|null, key: string, warnings?: object[] }|null>} Null when no
 *   connection is chosen; `key`: the `countingKey` of the tokenizer that counted them.
 */
export async function countWithConnection(directories, settingsContext, texts) {
    let state;
    try {
        state = tokenizerStateFor(directories, settingsContext);
    } catch (error) {
        console.warn('No connection to count with:', error?.message ?? error);
        return null;
    }
    if (!state) return null;
    const tokenizer = await openTokenizer(state, directories, { settingsContext });
    const counts = await countTextsWith(await tokenizer.storedCounter(), state, texts);
    tokenizer.writeTokenCounts().catch(error => console.error('Failed to store token counts:', error));
    const warnings = tokenizerResponseWarnings(state, tokenizer.resolved, tokenizer.outcome);
    return {
        counts, tokenizer: describeTokenizer(state, tokenizer.resolved, tokenizer.outcome), key: await countingKey(state, tokenizer),
        ...(warnings.length > 0 ? { warnings } : {}),
    };
}
