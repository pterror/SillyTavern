import { apiOf } from './connection.js';
import { knownModelName } from './backend-status.js';
import { chatCompletionStatus } from './endpoints/backends/chat-completions.js';
import { textCompletionStatus } from './endpoints/backends/text-completions.js';
import { koboldStatus } from './endpoints/backends/kobold.js';
import { novelStatus } from './endpoints/novelai.js';
import { hordeStatus } from './endpoints/horde.js';

/**
 * @typedef {object} ConnectionCheck
 * @property {boolean} ok the service answered the status check
 * @property {string | null} model the model in use: the server's loaded model where it reports one, else
 *   `connection/model`; null when unknown
 * @property {({ id: string } & Record<string, unknown>)[]} models the service's model list; [] when it gives none
 * @property {string | null} error why the check failed; null when `ok`
 */

const NO_ANSWER = 'The service didn’t answer the status check.';

/**
 * @param {unknown} list
 * @returns {ConnectionCheck['models']}
 */
function modelRecords(list) {
    if (!Array.isArray(list)) return [];
    return list.flatMap(record => {
        if (typeof record === 'string') return [{ id: record }];
        if (record === null || typeof record !== 'object') return [];
        const id = record.id ?? record.name;
        return typeof id === 'string' && id !== '' ? [{ ...record, id }] : [];
    });
}

/**
 * @param {any} body
 * @returns {string | null}
 */
const messageOf = body => (typeof body?.message === 'string' ? body.message : typeof body?.error?.message === 'string' ? body.error.message : null);

/**
 * Checks `connection` with its backend's status check, the one the status routes run.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./connection.js').Connection} connection
 * @param {() => Promise<import('./endpoints/macros.js').ScopeNames['names']>} namesOf names for macros in request headers
 * @returns {Promise<ConnectionCheck>}
 */
export async function checkConnection(directories, connection, namesOf) {
    const failed = (/** @type {any} */ body) => ({ ok: false, model: null, models: [], error: messageOf(body) ?? NO_ANSWER });
    const selected = connection.model === '' ? null : connection.model;
    switch (apiOf(connection)) {
        case 'openai': {
            const { status, body } = await chatCompletionStatus(directories, connection, namesOf);
            if (status >= 400 || body === undefined || body?.error) return failed(body);
            const list = Array.isArray(body) ? body : Array.isArray(body.data) ? body.data : body.models;
            return { ok: true, model: selected, models: modelRecords(list), error: null };
        }
        case 'textgenerationwebui': {
            const { status, body } = await textCompletionStatus(directories, connection);
            if (status >= 400 || body === undefined) return failed(body);
            return { ok: true, model: knownModelName(body.result) ?? selected, models: modelRecords(body.data), error: null };
        }
        case 'kobold': {
            const { status, body } = await koboldStatus(connection);
            if (status >= 400 || body === undefined || body.model === 'no_connection') return failed(body);
            return { ok: true, model: knownModelName(body.model) ?? null, models: [], error: null };
        }
        case 'novel': {
            const { status, body } = await novelStatus(directories, connection);
            if (status >= 400 || body === undefined || body?.error) return failed(body);
            return { ok: true, model: selected, models: [], error: null };
        }
        case 'koboldhorde': {
            const { status, body } = await hordeStatus();
            if (status >= 400 || body?.ok !== true) return failed(body);
            return { ok: true, model: null, models: [], error: null };
        }
        default:
            return { ok: false, model: null, models: [], error: 'No service is chosen.' };
    }
}
