import { TEXTGEN_TYPES } from './constants.js';
import { connectionFor, textTypeOf } from './connection.js';

const FIXED_SERVERS = {
    [TEXTGEN_TYPES.MANCER]: 'https://neuro.mancer.tech',
    [TEXTGEN_TYPES.TOGETHERAI]: 'https://api.together.xyz',
    [TEXTGEN_TYPES.INFERMATICAI]: 'https://api.totalgpt.ai',
    [TEXTGEN_TYPES.DREAMGEN]: 'https://dreamgen.com',
    [TEXTGEN_TYPES.OPENROUTER]: 'https://openrouter.ai/api',
    [TEXTGEN_TYPES.FEATHERLESS]: 'https://api.featherless.ai/v1',
};

/**
 * The model a text completion request names: the connection's, none for a server that serves only one.
 * @param {string} type
 * @param {string} model
 */
function resolveModel(type, model) {
    switch (type) {
        case TEXTGEN_TYPES.OOBA:
        case TEXTGEN_TYPES.GENERIC:
        case TEXTGEN_TYPES.TABBY:
        case TEXTGEN_TYPES.LLAMACPP:
            return model || undefined;
        case TEXTGEN_TYPES.OLLAMA:
            if (!model) {
                throw new Error('No Ollama model selected.');
            }
            return model;
        case TEXTGEN_TYPES.HUGGINGFACE:
            return 'tgi';
        case TEXTGEN_TYPES.KOBOLDCPP:
            return undefined;
        default:
            return model;
    }
}

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./settings-reads.js').SettingsContext} [context]
 * @returns {{ type: string, serverUrl: string, model: string|undefined, secretId: string|undefined }} `secretId`: the
 *   stored secret the connection chooses
 */
export function resolveTextGenBackend(directories, context = {}) {
    const connection = connectionFor(directories, context);
    const server = textServerOf(connection);
    if (!server) {
        throw new Error('No text completion backend is configured.');
    }
    return { ...server, model: resolveModel(server.type, connection.model) };
}

/**
 * The text completion server a connection sends to, none when it isn't one.
 * @param {import('./connection.js').Connection} connection
 * @returns {{ type: string, serverUrl: string, secretId: string|undefined } | undefined} `secretId`: the stored secret
 *   the connection chooses
 */
export function textServerOf(connection) {
    const type = textTypeOf(connection);
    if (!type) return undefined;
    return {
        type,
        serverUrl: Object.hasOwn(FIXED_SERVERS, type) ? FIXED_SERVERS[type] : connection.url,
        secretId: connection.secret ?? undefined,
    };
}
