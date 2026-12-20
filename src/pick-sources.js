import { createHash } from 'node:crypto';
import { DECLARATIONS, connectionOf } from './connection.js';
import { checkConnection } from './connection-check.js';
import { SecretManager, connectionSecret } from './endpoints/secrets.js';
import { hordeTextModels } from './endpoints/horde.js';
import { scopeNamesOf } from './endpoints/macros.js';
import { secretKeyOfType } from '../public/scripts/connection-settings.js';
import { CONNECTION_BYPASS_STATUS_CHECK, CONNECTION_SECRET, CONNECTION_TYPE } from '../public/scripts/settings.js';
import { read } from '../packages/features/settings/setting.js';

/**
 * @typedef {import('@st/settings/server').PickSource} PickSource
 * @typedef {import('@st/settings/server').StatusCheck} StatusCheck
 * @typedef {import('@st/settings/server').LiveContext} LiveContext
 * @typedef {import('./connection-check.js').ConnectionCheck} ConnectionCheck
 */

/** @param {LiveContext} at */
const directoriesOf = at => /** @type {import('./users.js').UserDirectoryList} */ (/** @type {any} */ (at.context.user).directories);

const fingerprint = (/** @type {string} */ text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

/**
 * Equal for equal connection settings and the same value behind `connection/secret`, so a replaced key is checked
 * again.
 * @param {LiveContext} at
 */
function connectionKey(at) {
    const values = DECLARATIONS.map(declaration => read(declaration, at.values));
    const secret = read(CONNECTION_SECRET, at.values);
    const secretValue = typeof secret === 'string' && secret !== '' ? connectionSecret(directoriesOf(at), secret) : '';
    return JSON.stringify([values, fingerprint(secretValue)]);
}

/** @param {LiveContext} at */
const bypassed = at => read(CONNECTION_BYPASS_STATUS_CHECK, at.values) === true;

/** By user handle. @type {Map<string, { key: string, check: Promise<ConnectionCheck> }>} */
const lastChecks = new Map();

/**
 * `checkConnection` at the settings `at`; the status check and the `models` source share a user's latest.
 * @param {LiveContext} at
 * @returns {Promise<ConnectionCheck>}
 */
function connectionCheckAt(at) {
    const key = connectionKey(at);
    const last = lastChecks.get(at.context.user.handle);
    if (last?.key === key) return last.check;
    const directories = directoriesOf(at);
    const owner = at.owner;
    const namesOf = async () => (await scopeNamesOf(directories, {
        avatar: owner && 'avatar' in owner ? owner.avatar : null,
        groupId: owner && 'group' in owner ? owner.group : null,
    })).names;
    const check = checkConnection(directories, connectionOf(at.values), namesOf);
    const handle = at.context.user.handle;
    const entry = { key, check };
    lastChecks.set(handle, entry);
    // A failed check is shared only while it runs, so the next read checks again.
    const forget = () => lastChecks.get(handle) === entry && lastChecks.delete(handle);
    void check.then(result => result.ok || forget(), forget);
    return check;
}

/** @type {StatusCheck} */
export const connectionStatus = {
    tag: 'connection',
    key: at => (bypassed(at) ? 'bypassed' : connectionKey(at)),
    async run(at) {
        if (bypassed(at)) return { state: 'skipped' };
        const check = await connectionCheckAt(at);
        return check.ok ? { state: 'ok', model: check.model } : { state: 'failed', error: check.error ?? 'The status check failed.' };
    },
};

/**
 * `models` from the connection's status check; none while the check is skipped.
 * @param {(at: LiveContext, check: ConnectionCheck) => void} [checked] told of each check's result
 * @returns {PickSource}
 */
export function modelsSource(checked) {
    return {
        key: at => (bypassed(at) ? 'bypassed' : connectionKey(at)),
        async options(at) {
            if (bypassed(at)) return [];
            const check = await connectionCheckAt(at);
            if (!check.ok) throw new Error(check.error ?? 'The status check failed.');
            checked?.(at, check);
            return check.models.map(record => ({ value: record.id, label: typeof record.name === 'string' && record.name !== '' ? record.name : record.id }));
        },
    };
}

/**
 * Checks a typed value before it is saved under a `SECRET_KEYS` entry: the label to save it under, or why it can't be
 * saved.
 * @typedef {(value: string) => { label: string } | { rejected: string }} SecretCheck
 */

/**
 * Upstream's checks of a Vertex AI service account (`onVertexAIValidateServiceAccount` in
 * public/scripts/chat-completion-settings.js); labeled with its `client_email`.
 * @type {SecretCheck}
 */
function serviceAccountCheck(value) {
    let parsed;
    try {
        parsed = JSON.parse(value);
    } catch {
        return { rejected: 'The service account isn’t valid JSON.' };
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { rejected: 'The service account isn’t a JSON object.' };
    const missing = ['type', 'project_id', 'private_key', 'client_email', 'client_id'].filter(field => !parsed[field]);
    if (missing.length > 0) return { rejected: `The service account lacks ${missing.join(', ')}.` };
    if (parsed.type !== 'service_account') return { rejected: 'The JSON isn’t a service account (its type isn’t "service_account").' };
    return { label: String(parsed.client_email) };
}

/** By `SECRET_KEYS` entry; entries without one take any value. */
const SECRET_CHECKS = Object.freeze(/** @type {Record<string, SecretCheck>} */ ({ vertexai_service_account_json: serviceAccountCheck }));

/** @param {LiveContext} at */
function secretKeyAt(at) {
    const type = read(CONNECTION_TYPE, at.values);
    return typeof type === 'string' && type !== '' ? secretKeyOfType(type, at.values) : null;
}

/**
 * The keys saved under the connection type's `SECRET_KEYS` entry, with masked values.
 * @param {LiveContext} at
 */
function savedKeysAt(at) {
    const key = secretKeyAt(at);
    return key === null ? [] : new SecretManager(directoriesOf(at)).getSecretState()[key] ?? [];
}

/**
 * `secrets`: the keys saved under the connection type's `SECRET_KEYS` entry, by label; values are never listed. A
 * typed value is saved as a new key.
 * @type {PickSource}
 */
export const secretsSource = {
    key: at => JSON.stringify([secretKeyAt(at), savedKeysAt(at).map(secret => [secret.id, secret.label])]),
    async options(at) {
        return savedKeysAt(at).map(secret => ({ value: secret.id, label: secret.label || 'Unlabeled' }));
    },
    async create(at, value) {
        const key = secretKeyAt(at);
        if (key === null) return { rejected: 'Choose a service first.' };
        if (value.trim() === '') return { rejected: 'Type a key to save.' };
        const checked = SECRET_CHECKS[key]?.(value) ?? { label: `Added ${new Date().toISOString().slice(0, 10)}` };
        if ('rejected' in checked) return checked;
        return { value: new SecretManager(directoriesOf(at)).writeSecret(key, value, checked.label) };
    },
    async rename(at, value, label) {
        const key = secretKeyAt(at);
        if (key === null || !savedKeysAt(at).some(secret => secret.id === value)) return 'There is no such key.';
        new SecretManager(directoriesOf(at)).renameSecret(key, value, label);
        return null;
    },
    async remove(at, value) {
        const key = secretKeyAt(at);
        if (key === null || !savedKeysAt(at).some(secret => secret.id === value)) return 'There is no such key.';
        new SecretManager(directoriesOf(at)).deleteSecret(key, value);
        return null;
    },
};

/**
 * `horde-models`: AI Horde's text models, by name with their worker count.
 * @type {PickSource}
 */
export const hordeModelsSource = {
    key: () => 'horde',
    async options() {
        const reply = await hordeTextModels(false);
        if (reply.status >= 400 || !Array.isArray(reply.body)) throw new Error('AI Horde sent no model list.');
        return reply.body.flatMap(model => (typeof model?.name === 'string' ? [{ value: model.name, label: typeof model.count === 'number' ? `${model.name} (${model.count})` : model.name }] : []));
    },
};
