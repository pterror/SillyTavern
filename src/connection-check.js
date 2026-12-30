import { apiOf, textTypeOf } from './connection.js';
import { SERVER_CONTEXT_TYPES } from '@st/settings/model-limits';
import { CONNECTION_TYPES } from './connection-settings.js';
import { knownModelName } from './backend-status.js';
import { chatCompletionStatus } from './endpoints/backends/chat-completions.js';
import { textCompletionProps, textCompletionStatus } from './endpoints/backends/text-completions.js';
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
 * @property {string[]} notes warnings that come with an `ok` check
 * @property {number | null} context the context size the service reports for the model: a `SERVER_CONTEXT_TYPES`
 *   server's, NovelAI's Kayra limit for the subscription tier; null when it reports none
 * @property {import('./status-reply.js').StatusReply | null} answer the status check's reply; null when there was no
 *   check
 */

const NO_ANSWER = 'The service didn’t answer the status check.';
/** NovelAI's Kayra context limit by subscription `tier` (1 Tablet, 2 Scroll, 3 Opus), as upstream's page had it. */
const KAYRA_TIER_CONTEXT = Object.freeze(/** @type {Record<number, number>} */ ({ 1: 4096, 2: 8192, 3: 8192 }));
const UNCHECKED = 'This service has no status check: the key is saved, but only a test message shows that it works.';
export const NO_LIST = 'The service didn’t send its model list.';
const PROXIED = 'Requests go through the reverse proxy. A proxy you don’t run yourself can read your messages.';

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
 * Checks `connection` with its backend's status check.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./connection.js').Connection} connection
 * @param {() => Promise<import('./endpoints/macros.js').ScopeNames['names']>} namesOf names for macros in request headers
 * @returns {Promise<ConnectionCheck>}
 */
export async function checkConnection(directories, connection, namesOf) {
    const known = connection.type === undefined ? undefined : CONNECTION_TYPES[connection.type];
    const notes = known?.proxy && connection.url !== '' ? [PROXIED] : [];
    const checked = await serviceCheck(directories, connection, namesOf);
    if (!checked.ok && known?.unchecked) {
        const keyed = connection.secret !== null || (known.proxy === true && connection.url !== '');
        return keyed ? { ...checked, ok: true, error: null, model: connection.model === '' ? null : connection.model, notes: [UNCHECKED, ...notes] } : { ...checked, error: 'No API key is chosen.' };
    }
    if (!checked.ok && known?.optionalCheck !== undefined && known.optionalCheck === connection.mode) {
        return { ...checked, ok: true, error: null, model: connection.model === '' ? null : connection.model, notes: [checked.error ?? NO_ANSWER, ...notes] };
    }
    return { ...checked, notes: [...checked.notes, ...notes] };
}

/**
 * The context size a `SERVER_CONTEXT_TYPES` server reports; null for other types, or when it reports none.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./connection.js').Connection} connection
 * @returns {Promise<number | null>}
 */
async function serverContext(directories, connection) {
    if (!SERVER_CONTEXT_TYPES.includes(textTypeOf(connection) ?? '')) return null;
    const props = await textCompletionProps(directories, connection).catch(() => null);
    const size = props?.default_generation_settings?.n_ctx;
    return typeof size === 'number' && size > 0 ? size : null;
}

/**
 * The status check of `connection`'s backend.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./connection.js').Connection} connection
 * @param {() => Promise<import('./endpoints/macros.js').ScopeNames['names']>} namesOf
 * @returns {Promise<ConnectionCheck>}
 */
async function serviceCheck(directories, connection, namesOf) {
    /** @param {import('./status-reply.js').StatusReply} reply */
    const failed = reply => ({ ok: false, model: null, models: [], error: messageOf(reply.body) ?? NO_ANSWER, notes: [], answer: reply, context: null });
    /**
     * @param {string | null} model
     * @param {unknown} list
     * @param {import('./status-reply.js').StatusReply} reply
     */
    const passed = (model, list, reply, notes = /** @type {string[]} */ ([]), context = /** @type {number | null} */ (null)) => ({ ok: true, model, models: modelRecords(list), error: null, notes, answer: reply, context });
    const selected = connection.model === '' ? null : connection.model;
    switch (apiOf(connection)) {
        case 'openai': {
            const reply = await chatCompletionStatus(directories, connection, namesOf);
            const { status, body } = reply;
            // `bypass`: the service answers, but its model list couldn't be had.
            if (status < 400 && body?.bypass === true) return passed(selected, [], reply, [typeof body.message === 'string' ? `${NO_LIST} It answered: ${body.message}` : NO_LIST]);
            if (status >= 400 || body === undefined || body?.error) return failed(reply);
            return passed(selected, Array.isArray(body) ? body : Array.isArray(body.data) ? body.data : body.models, reply);
        }
        case 'textgenerationwebui': {
            const reply = await textCompletionStatus(directories, connection);
            const { status, body } = reply;
            if (status >= 400 || body === undefined) return failed(reply);
            return passed(knownModelName(body.result) ?? selected, body.data, reply, [], await serverContext(directories, connection));
        }
        case 'kobold': {
            const reply = await koboldStatus(connection);
            const { status, body } = reply;
            if (status >= 400 || body === undefined || body.model === 'no_connection') return failed(reply);
            return passed(knownModelName(body.model) ?? null, [], reply);
        }
        case 'novel': {
            const reply = await novelStatus(directories, connection);
            const { status, body } = reply;
            if (status >= 400 || body === undefined || body?.error) return failed(reply);
            const tierContext = connection.model.includes('kayra') ? KAYRA_TIER_CONTEXT[body.tier] ?? null : null;
            return passed(selected, [], reply, [], tierContext);
        }
        case 'koboldhorde': {
            const reply = await hordeStatus();
            if (reply.status >= 400 || reply.body?.ok !== true) return failed(reply);
            return passed(null, [], reply);
        }
        default:
            return { ok: false, model: null, models: [], error: 'No service is chosen.', notes: [], answer: null, context: null };
    }
}
