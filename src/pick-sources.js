import { createHash } from 'node:crypto';
import { DECLARATIONS, connectionOf } from './connection.js';
import { NO_LIST, checkConnection } from './connection-check.js';
import { SecretManager, connectionSecret } from './endpoints/secrets.js';
import { hordeTextModels } from './endpoints/horde.js';
import { openRouterCredits, openRouterModelProviders } from './endpoints/openrouter.js';
import { nanoGptCredits, nanoGptModelProviders } from './endpoints/nanogpt.js';
import { scopeNamesOf } from './endpoints/macros.js';
import { MODEL_LIST_FIELDS, secretKeyOfType } from './connection-settings.js';
import { MODEL_CHOICES, NANOGPT_PROVIDERS, OPENROUTER_PROVIDERS, OPENROUTER_QUANTIZATIONS } from './provider-choices.js';
import { TOKENIZER_CHOICES } from './tokenizer-choices.js';
import { CHAT_GROUP_MODELS, CHAT_SORT_MODELS, CONNECTION_BYPASS_STATUS_CHECK, CONNECTION_TYPE } from './settings-model/settings.js';
import { read } from '../packages/features/settings/setting.js';
import { idIn } from './settings-reads.js';

/**
 * @typedef {import('@st/settings/server').PickSource} PickSource
 * @typedef {import('@st/settings/server').StatusCheck} StatusCheck
 * @typedef {import('@st/settings/server').LiveContext} LiveContext
 * @typedef {import('./connection-check.js').ConnectionCheck} ConnectionCheck
 * @typedef {import('@st/settings/protocol').PickOption} PickOption
 */

/** @param {LiveContext} at */
const directoriesOf = at => /** @type {import('./users.js').UserDirectoryList} */ (/** @type {any} */ (at.context.user).directories);

const fingerprint = (/** @type {string} */ text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

/**
 * Equal for equal connection settings and the same value behind the secret sent, so a replaced key is checked again.
 * @param {LiveContext} at
 */
function connectionKey(at) {
    const values = DECLARATIONS.map(declaration => read(declaration, at.values));
    const secret = connectionOf(at.values).secret;
    const secretValue = secret === null ? '' : connectionSecret(directoriesOf(at), secret);
    return JSON.stringify([values, fingerprint(secretValue)]);
}

/** @param {LiveContext} at */
const bypassed = at => read(CONNECTION_BYPASS_STATUS_CHECK, at.values) === true;

/** By user handle. @type {Map<string, { key: string, check: Promise<ConnectionCheck> }>} */
const lastChecks = new Map();

/**
 * `checkConnection` at the settings `at`; the status check and the `models` source share a user's running one.
 * @param {LiveContext} at
 * @returns {Promise<ConnectionCheck>}
 */
function connectionCheckAt(at) {
    const key = connectionKey(at);
    const last = lastChecks.get(at.context.user.handle);
    if (last?.key === key) return last.check;
    const directories = directoriesOf(at);
    const namesOf = async () => (await scopeNamesOf(directories, { character: idIn(at.character), tab: at.context })).names;
    const check = checkConnection(directories, connectionOf(at.values), namesOf);
    const handle = at.context.user.handle;
    const entry = { key, check };
    lastChecks.set(handle, entry);
    // Shared only while it runs: settingsFeature keeps the results, and drops them to check again.
    const forget = () => lastChecks.get(handle) === entry && lastChecks.delete(handle);
    void check.then(forget, forget);
    return check;
}

const usd = (/** @type {number} */ amount) => `$${amount.toFixed(2)}`;

/**
 * What is left on the account behind `key`, by connection type, for services that say.
 * @type {Readonly<Record<string, (key: string) => Promise<string | null>>>}
 */
const BALANCES = Object.freeze({
    async openrouter(key) {
        const credits = await openRouterCredits(key);
        return credits === null ? null : `${usd(credits.remaining)} of ${usd(credits.total_credits)} credits left`;
    },
    async nanogpt(key) {
        const credits = await nanoGptCredits(key);
        if (credits === null) return null;
        const parts = [`${usd(credits.usd_balance)} left`];
        if (credits.nano_balance > 0) parts.push(`${credits.nano_balance.toFixed(3)} NANO`);
        if (credits.subscription?.active) parts.push('subscription active');
        return parts.join(', ');
    },
});

/**
 * `BALANCES` for the connection at `at`; null where the service doesn't say or the lookup fails.
 * @param {LiveContext} at
 * @returns {Promise<string | null>}
 */
async function balanceAt(at) {
    const connection = connectionOf(at.values);
    const balance = connection.type === undefined ? undefined : BALANCES[connection.type];
    const key = connection.secret === null ? '' : connectionSecret(directoriesOf(at), connection.secret);
    if (balance === undefined || key === '') return null;
    return balance(key).catch(error => {
        console.warn('[connection status] no balance:', error);
        return null;
    });
}

/**
 * The connection's status check, shown on the Connection page.
 * @param {(at: LiveContext, check: ConnectionCheck) => void} [checked] told of each check's result
 * @returns {StatusCheck}
 */
export const connectionStatus = checked => ({
    tag: 'connection',
    key: at => (bypassed(at) ? 'bypassed' : connectionKey(at)),
    async run(at) {
        if (bypassed(at)) return { state: 'skipped' };
        const check = await connectionCheckAt(at);
        if (!check.ok) return { state: 'failed', error: check.error ?? 'The status check failed.' };
        checked?.(at, check);
        return { state: 'ok', model: check.model, notes: check.notes, balance: await balanceAt(at), answer: check.answer };
    },
});

/**
 * @param {unknown} record
 * @param {string} path dotted
 * @returns {unknown}
 */
const atPath = (record, path) => path.split('.').reduce((/** @type {any} */ value, key) => value?.[key], record);

/**
 * The model records of a `MODEL_LIST_FIELDS` type as options: sorted by `chat/sort_models` and, with
 * `chat/group_models`, grouped by vendor in order of first appearance, as the drawer lists them.
 * @param {ConnectionCheck['models']} records
 * @param {NonNullable<typeof MODEL_LIST_FIELDS[string]>} fields
 * @param {Record<string, unknown>} values
 * @returns {PickOption[]}
 */
export function listedModels(records, fields, values) {
    const text = (/** @type {unknown} */ value) => (typeof value === 'string' ? value : '');
    const number = (/** @type {unknown} */ value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
    const sort = read(CHAT_SORT_MODELS, values);
    const byPrice = (/** @type {string | undefined} */ path) => (/** @type {any} */ a, /** @type {any} */ b) => (path === undefined ? 0 : number(atPath(a, path)) - number(atPath(b, path)));
    const compare = sort === 'context_length' ? (/** @type {any} */ a, /** @type {any} */ b) => number(atPath(b, fields.context)) - number(atPath(a, fields.context))
        : sort === 'pricing.prompt' ? byPrice(fields.prompt)
            : sort === 'pricing.completion' ? byPrice(fields.reply)
                : (/** @type {any} */ a, /** @type {any} */ b) => text(atPath(a, fields.name)).localeCompare(text(atPath(b, fields.name)));
    const { only, skip } = fields;
    const listed = records.filter(record => {
        const kept = only === undefined ? undefined : atPath(record, only.path);
        if (only !== undefined && kept !== only.is && !(Array.isArray(kept) && kept.includes(only.is))) return false;
        return skip === undefined || !text(atPath(record, skip.path)).toLowerCase().includes(skip.contains);
    });
    const sorted = listed.sort((a, b) => a.id.localeCompare(b.id)).sort(compare);
    const vendorOf = (/** @type {any} */ record) => {
        const whole = text(atPath(record, fields.vendor.path)) || record.id;
        const split = fields.vendor.splits.find(each => whole.includes(each));
        const vendor = (split === undefined ? whole : whole.split(split)[0]).trim() || 'Other';
        return fields.vendor.lower ? vendor.toLowerCase() : vendor;
    };
    const option = (/** @type {any} */ record) => ({ value: record.id, label: text(atPath(record, fields.name)) || record.id });
    if (read(CHAT_GROUP_MODELS, values) !== true) return sorted.map(option);
    /** @type {Map<string, PickOption[]>} */
    const groups = new Map();
    for (const record of sorted) {
        const vendor = vendorOf(record);
        if (!groups.has(vendor)) groups.set(vendor, []);
        groups.get(vendor)?.push({ ...option(record), group: vendor });
    }
    return [...groups.values()].flat();
}

/** @param {LiveContext} at */
const typeAt = at => {
    const type = read(CONNECTION_TYPE, at.values);
    return typeof type === 'string' ? type : '';
};

/**
 * `models`: a type's `MODEL_CHOICES`, else the connection's status check's list (none while the check is skipped),
 * sorted and grouped by `MODEL_LIST_FIELDS` where the type has them.
 * @param {(at: LiveContext, check: ConnectionCheck) => void} [checked] told of each check's result
 * @returns {PickSource}
 */
export function modelsSource(checked) {
    return {
        key: at => {
            if (Object.hasOwn(MODEL_CHOICES, typeAt(at))) return `choices:${typeAt(at)}`;
            return bypassed(at) ? 'bypassed' : JSON.stringify([connectionKey(at), read(CHAT_SORT_MODELS, at.values), read(CHAT_GROUP_MODELS, at.values)]);
        },
        async options(at) {
            const choices = MODEL_CHOICES[typeAt(at)];
            if (choices !== undefined) return choices;
            if (bypassed(at)) throw new Error('Models aren’t listed while “Bypass status check” is on.');
            const check = await connectionCheckAt(at);
            if (!check.ok) throw new Error(check.error ?? 'The status check failed.');
            checked?.(at, check);
            if (check.models.length === 0) throw new Error(check.notes[0] ?? NO_LIST);
            const fields = MODEL_LIST_FIELDS[typeAt(at)];
            if (fields !== undefined) return listedModels(check.models, fields, at.values);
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

/**
 * The `SECRET_KEYS` entry a secrets pick lists: the one its field declares (`slot`), else the connection type's.
 * @param {LiveContext} at
 * @param {import('@st/settings/protocol').Field} field
 */
function secretKeyAt(at, field) {
    if (field.slot !== undefined) return field.slot;
    const type = typeAt(at);
    return type !== '' ? secretKeyOfType(type, at.values) : null;
}

/**
 * The keys saved under `secretKeyAt`, named by secretLabelOf.
 * @param {LiveContext} at
 * @param {import('@st/settings/protocol').Field} field
 */
function savedKeysAt(at, field) {
    const key = secretKeyAt(at, field);
    return key === null ? [] : new SecretManager(directoriesOf(at)).namedSecrets(key);
}

/**
 * `savedKeysAt` as options, plus the field's chosen key when they lack it (saved under another entry, or deleted): the
 * Picker draws a value no option has as the value itself, a key's id.
 * @param {LiveContext} at
 * @param {import('@st/settings/protocol').Field} field
 * @returns {import('@st/settings/protocol').PickOption[]}
 */
function secretOptionsAt(at, field) {
    const options = savedKeysAt(at, field).map(secret => ({ value: secret.id, label: secret.label }));
    const chosen = at.values[field.setting];
    if (typeof chosen !== 'string' || chosen === '' || options.some(option => option.value === chosen)) return options;
    const elsewhere = new SecretManager(directoriesOf(at)).namedSecretById(chosen);
    return [...options, { value: chosen, label: elsewhere?.label ?? 'Missing key' }];
}

/**
 * `secrets`: the keys saved under the pick's `SECRET_KEYS` entry (`secretKeyAt`), by secretLabelOf; values are never
 * listed. A typed value is saved as a new key.
 * @type {PickSource}
 */
export const secretsSource = {
    secret: true,
    key: (at, field) => JSON.stringify([secretKeyAt(at, field), secretOptionsAt(at, field)]),
    async options(at, field) {
        return secretOptionsAt(at, field);
    },
    async create(at, value, field) {
        const key = secretKeyAt(at, field);
        if (key === null) return { rejected: 'Choose a service first.' };
        if (value.trim() === '') return { rejected: 'Type a key to save.' };
        const checked = SECRET_CHECKS[key]?.(value) ?? { label: `Added ${new Date().toISOString().slice(0, 10)}` };
        if ('rejected' in checked) return checked;
        return { value: new SecretManager(directoriesOf(at)).writeSecret(key, value, checked.label) };
    },
    async rename(at, value, label, field) {
        const key = secretKeyAt(at, field);
        if (key === null || !savedKeysAt(at, field).some(secret => secret.id === value)) return 'There is no such key.';
        new SecretManager(directoriesOf(at)).renameSecret(key, value, label);
        return null;
    },
    async remove(at, value, field) {
        const key = secretKeyAt(at, field);
        if (key === null || !savedKeysAt(at, field).some(secret => secret.id === value)) return 'There is no such key.';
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
    async options(at) {
        const reply = await hordeTextModels(at.force);
        if (reply.status >= 400 || !Array.isArray(reply.body)) throw new Error('AI Horde sent no model list.');
        return reply.body.flatMap(model => (typeof model?.name === 'string' ? [{ value: model.name, label: typeof model.count === 'number' ? `${model.name} (${model.count})` : model.name }] : []));
    },
};

/**
 * A source of fixed choices.
 * @param {readonly { value: string, label: string }[]} choices
 * @returns {PickSource}
 */
const fixedSource = choices => ({ key: () => '', options: async () => choices });

/** `tokenizers` */
export const tokenizersSource = fixedSource(TOKENIZER_CHOICES);

/** `openrouter-quantizations` */
export const openRouterQuantizationsSource = fixedSource(OPENROUTER_QUANTIZATIONS);

/** @param {LiveContext} at */
const modelAt = at => connectionOf(at.values).model;

/**
 * `openrouter-providers`: the providers serving the connection's model, or every provider when OpenRouter names none
 * for it, as the drawer offers them.
 * @type {PickSource}
 */
export const openRouterProvidersSource = {
    key: modelAt,
    async options(at) {
        const model = modelAt(at);
        const serving = model.includes('/') ? await openRouterModelProviders(model) : [];
        return (serving.length > 0 ? serving : OPENROUTER_PROVIDERS).map(name => ({ value: name, label: name }));
    },
};

/**
 * `nanogpt-providers`: Auto, then the providers NanoGPT lets a request choose for the connection's model (every
 * provider when no model is set), as the drawer offers them.
 * @type {PickSource}
 */
export const nanoGptProvidersSource = {
    key: modelAt,
    async options(at) {
        const model = modelAt(at);
        const labelOf = (/** @type {string} */ id) => NANOGPT_PROVIDERS.find(provider => provider.id === id)?.label ?? id;
        const auto = { value: '', label: 'Auto' };
        if (model === '') return [auto, ...NANOGPT_PROVIDERS.map(provider => ({ value: provider.id, label: provider.label }))];
        const { supportsProviderSelection, providers } = await nanoGptModelProviders(model);
        return [auto, ...(supportsProviderSelection ? providers.map(id => ({ value: id, label: labelOf(id) })) : [])];
    },
};
