import { read } from '../packages/areas/settings/setting.js';
import {
    CONNECTION_TYPE, CONNECTION_MODE, CONNECTION_URL, CONNECTION_SECRET, CONNECTION_MODEL, CONNECTION_BYPASS_STATUS_CHECK, CONNECTION_PROMPT_POST_PROCESSING, CONNECTION_OPENROUTER_USE_FALLBACK, CONNECTION_OPENROUTER_PROVIDERS, CONNECTION_OPENROUTER_QUANTIZATIONS, CONNECTION_OPENROUTER_ALLOW_FALLBACKS, CONNECTION_OPENROUTER_MIDDLEOUT, CONNECTION_SILICONFLOW_ENDPOINT, CONNECTION_MINIMAX_ENDPOINT, CONNECTION_NANOGPT_PROVIDER, CONNECTION_NANOGPT_PAYG_OVERRIDE, CONNECTION_POLLINATIONS_ENDPOINT, CONNECTION_OPENAI_COMPATIBLE_INCLUDE_BODY, CONNECTION_OPENAI_COMPATIBLE_EXCLUDE_BODY, CONNECTION_OPENAI_COMPATIBLE_INCLUDE_HEADERS, CONNECTION_VERTEXAI_AUTH_MODE, CONNECTION_VERTEXAI_REGION, CONNECTION_VERTEXAI_EXPRESS_PROJECT_ID, CONNECTION_ZAI_ENDPOINT, CONNECTION_WORKERS_AI_ACCOUNT_ID, CONNECTION_AZURE_OPENAI_DEPLOYMENT_NAME, CONNECTION_AZURE_OPENAI_API_VERSION, CONNECTION_HORDE_MODELS, CONNECTION_HORDE_AUTO_ADJUST_RESPONSE_LENGTH, CONNECTION_HORDE_AUTO_ADJUST_CONTEXT_LENGTH, CONNECTION_HORDE_TRUSTED_WORKERS_ONLY,
} from '../public/scripts/settings.js';
import { CONNECTION_TYPES, connectionOfPage, modeOf, modelPathOf, pickersOf } from '../public/scripts/connection-settings.js';
import { schemaOf } from '../public/scripts/setting-schemas.js';
import { settingsDocumentOf } from './settings-documents.js';
import { readAllSettings } from './settings-store.js';
import { koboldCppAt } from './backend-status.js';

// The connection a generation, a status check or a count reads (docs/design/settings.md, Presets): its settings by name
// (`connection/type`, `mode`, `url`, `model`, `secret` and the type's options) as the context's places resolve them.

/** Every connection setting's declaration. */
const DECLARATIONS = [
    CONNECTION_TYPE, CONNECTION_MODE, CONNECTION_URL, CONNECTION_SECRET, CONNECTION_MODEL, CONNECTION_BYPASS_STATUS_CHECK, CONNECTION_PROMPT_POST_PROCESSING, CONNECTION_OPENROUTER_USE_FALLBACK, CONNECTION_OPENROUTER_PROVIDERS, CONNECTION_OPENROUTER_QUANTIZATIONS, CONNECTION_OPENROUTER_ALLOW_FALLBACKS, CONNECTION_OPENROUTER_MIDDLEOUT, CONNECTION_SILICONFLOW_ENDPOINT, CONNECTION_MINIMAX_ENDPOINT, CONNECTION_NANOGPT_PROVIDER, CONNECTION_NANOGPT_PAYG_OVERRIDE, CONNECTION_POLLINATIONS_ENDPOINT, CONNECTION_OPENAI_COMPATIBLE_INCLUDE_BODY, CONNECTION_OPENAI_COMPATIBLE_EXCLUDE_BODY, CONNECTION_OPENAI_COMPATIBLE_INCLUDE_HEADERS, CONNECTION_VERTEXAI_AUTH_MODE, CONNECTION_VERTEXAI_REGION, CONNECTION_VERTEXAI_EXPRESS_PROJECT_ID, CONNECTION_ZAI_ENDPOINT, CONNECTION_WORKERS_AI_ACCOUNT_ID, CONNECTION_AZURE_OPENAI_DEPLOYMENT_NAME, CONNECTION_AZURE_OPENAI_API_VERSION, CONNECTION_HORDE_MODELS, CONNECTION_HORDE_AUTO_ADJUST_RESPONSE_LENGTH, CONNECTION_HORDE_AUTO_ADJUST_CONTEXT_LENGTH, CONNECTION_HORDE_TRUSTED_WORKERS_ONLY,
];

/**
 * @typedef {object} Connection
 * @property {string | undefined} type `connection/type`; none: no connection is chosen
 * @property {'chat' | 'text' | undefined} mode the mode the type is used in
 * @property {string} url `connection/url`; '' the service's own address
 * @property {string} model the model stated, else the type's default; '' none
 * @property {string | null} secret the id of the stored secret chosen, null for none
 * @property {boolean} koboldCpp for a KoboldAI connection, whether its server was last found to be KoboldCpp
 * @property {Readonly<Record<string, unknown>>} values every connection setting's value, by name: a type's options
 *   are read from it with `read(X, values)`
 */

/**
 * The connection the values of its settings make.
 * @param {Readonly<Record<string, unknown>>} values each connection setting's value by name, as it resolves
 * @param {(url: string) => boolean | undefined} [koboldCppOf] what the KoboldAI server at a URL was last found to be
 * @returns {Connection}
 */
export function connectionOf(values, koboldCppOf = koboldCppAt) {
    const stated = read(CONNECTION_TYPE, values);
    const type = typeof stated === 'string' && Object.hasOwn(CONNECTION_TYPES, stated) ? stated : undefined;
    const mode = modeOf(type, read(CONNECTION_MODE, values));
    const url = String(read(CONNECTION_URL, values) ?? '');
    const model = String(read(CONNECTION_MODEL, values) ?? '');
    const modelPath = modelPathOf(type, mode);
    const defaultModel = modelPath === undefined ? '' : String(schemaOf(CONNECTION_MODEL.name)?.pageDefaults?.[modelPath] ?? '');
    const secret = read(CONNECTION_SECRET, values);
    return {
        type,
        mode,
        url,
        model: model === '' ? defaultModel : model,
        secret: typeof secret === 'string' && secret !== '' ? secret : null,
        koboldCpp: type === 'kobold' && url !== '' && koboldCppOf(url) === true,
        values,
    };
}

/**
 * The connection the settings choose in a context.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./settings-reads.js').SettingsContext} context
 * @returns {Connection}
 */
export function connectionFor(directories, context) {
    const names = DECLARATIONS.map(declaration => declaration.name);
    const document = settingsDocumentOf(directories);
    if (document) {
        const answers = document.resolve(context.places ?? [], names);
        return connectionOf(Object.fromEntries(names.map(name => [name, answers[name]?.value])));
    }
    // Settings not yet held as a model are upstream's.
    return connectionOfUpstream(readAllSettings(directories));
}

/**
 * The connection upstream's settings (the page's shape) choose, through the page's mapping of its paths.
 * @param {Record<string, any>} settings
 * @returns {Connection}
 */
export function connectionOfUpstream(settings) {
    const stated = connectionOfPage(settings);
    return connectionOf(Object.fromEntries(DECLARATIONS.map(({ name }) => [name, Object.hasOwn(stated, name) ? stated[name] : schemaOf(name)?.default])));
}

/**
 * What of a connection the settings' limits follow (`@st/settings/model-limits`).
 * @param {Connection} connection
 * @returns {import('../packages/areas/settings/model-limits.ts').LimitedConnection}
 */
export function limitedConnectionOf(connection) {
    return { api: apiOf(connection) ?? '', source: chatSourceOf(connection) ?? '', model: connection.model, textType: textTypeOf(connection) ?? '' };
}

/**
 * The API the connection generates with, by upstream's name of it (`main_api`): KoboldAI's server, when KoboldCpp,
 * generates as a text completion server.
 * @param {Connection} connection
 * @returns {'openai' | 'textgenerationwebui' | 'kobold' | 'novel' | 'koboldhorde' | undefined}
 */
export function apiOf(connection) {
    return /** @type {any} */ (pickersOf(connection.type, connection.mode, connection.koboldCpp).main_api);
}

/**
 * The chat completion source a connection in chat mode is.
 * @param {Connection} connection
 * @returns {string | undefined}
 */
export function chatSourceOf(connection) {
    return connection.mode === 'chat' && connection.type !== undefined ? CONNECTION_TYPES[connection.type]?.chat : undefined;
}

/**
 * The text completion type a connection generating as a text completion server is: KoboldAI's, KoboldCpp.
 * @param {Connection} connection
 * @returns {string | undefined}
 */
export function textTypeOf(connection) {
    return apiOf(connection) === 'textgenerationwebui' && connection.type !== undefined ? CONNECTION_TYPES[connection.type]?.text : undefined;
}

/**
 * KoboldAI's API address for the connection's server.
 * @param {Connection} connection
 */
export function koboldApiOf(connection) {
    return connection.url === '' ? '' : `${connection.url.replace(/\/+$/, '')}/api`;
}

/**
 * The model a chat completion request names: the connection's; none for OpenRouter's "the website's choice".
 * @param {Connection} connection
 * @returns {string | null}
 */
export function chatModelOf(connection) {
    return chatSourceOf(connection) === 'openrouter' && connection.model === 'OR_Website' ? null : connection.model;
}
