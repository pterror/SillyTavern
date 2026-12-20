import { read } from '../packages/features/settings/setting.js';
import {
    CONNECTION_TYPE, CONNECTION_MODE, CONNECTION_URL, CONNECTION_SECRET, CONNECTION_PROXY_PASSWORD, CONNECTION_MODEL, CONNECTION_BYPASS_STATUS_CHECK, CONNECTION_PROMPT_POST_PROCESSING, CONNECTION_OPENROUTER_USE_FALLBACK, CONNECTION_OPENROUTER_PROVIDERS, CONNECTION_OPENROUTER_QUANTIZATIONS, CONNECTION_OPENROUTER_ALLOW_FALLBACKS, CONNECTION_OPENROUTER_MIDDLEOUT, CONNECTION_SILICONFLOW_ENDPOINT, CONNECTION_MINIMAX_ENDPOINT, CONNECTION_NANOGPT_PROVIDER, CONNECTION_NANOGPT_PAYG_OVERRIDE, CONNECTION_POLLINATIONS_ENDPOINT, CONNECTION_OPENAI_COMPATIBLE_INCLUDE_BODY, CONNECTION_OPENAI_COMPATIBLE_EXCLUDE_BODY, CONNECTION_OPENAI_COMPATIBLE_INCLUDE_HEADERS, CONNECTION_VERTEXAI_AUTH_MODE, CONNECTION_VERTEXAI_REGION, CONNECTION_VERTEXAI_EXPRESS_PROJECT_ID, CONNECTION_ZAI_ENDPOINT, CONNECTION_WORKERS_AI_ACCOUNT_ID, CONNECTION_AZURE_OPENAI_DEPLOYMENT_NAME, CONNECTION_AZURE_OPENAI_API_VERSION, CONNECTION_HORDE_MODELS, CONNECTION_HORDE_AUTO_ADJUST_RESPONSE_LENGTH, CONNECTION_HORDE_AUTO_ADJUST_CONTEXT_LENGTH, CONNECTION_HORDE_TRUSTED_WORKERS_ONLY,
} from '../public/scripts/settings.js';
import { CONNECTION_TYPES, connectionOfPage, modeOf, modelPathOf, pickersOf } from '../public/scripts/connection-settings.js';
import { schemaOf } from '../public/scripts/setting-schemas.js';
import { PAGE_DEFAULTS } from '../public/scripts/upstream-paths.js';
import { settingsDocumentOf } from './settings-documents.js';
import { readAllSettings } from './settings-store.js';
import { koboldCppAt } from './backend-status.js';

// Resolves the `connection/*` settings that generation, status checks and token counts use.

export const DECLARATIONS = [
    CONNECTION_TYPE, CONNECTION_MODE, CONNECTION_URL, CONNECTION_SECRET, CONNECTION_PROXY_PASSWORD, CONNECTION_MODEL, CONNECTION_BYPASS_STATUS_CHECK, CONNECTION_PROMPT_POST_PROCESSING, CONNECTION_OPENROUTER_USE_FALLBACK, CONNECTION_OPENROUTER_PROVIDERS, CONNECTION_OPENROUTER_QUANTIZATIONS, CONNECTION_OPENROUTER_ALLOW_FALLBACKS, CONNECTION_OPENROUTER_MIDDLEOUT, CONNECTION_SILICONFLOW_ENDPOINT, CONNECTION_MINIMAX_ENDPOINT, CONNECTION_NANOGPT_PROVIDER, CONNECTION_NANOGPT_PAYG_OVERRIDE, CONNECTION_POLLINATIONS_ENDPOINT, CONNECTION_OPENAI_COMPATIBLE_INCLUDE_BODY, CONNECTION_OPENAI_COMPATIBLE_EXCLUDE_BODY, CONNECTION_OPENAI_COMPATIBLE_INCLUDE_HEADERS, CONNECTION_VERTEXAI_AUTH_MODE, CONNECTION_VERTEXAI_REGION, CONNECTION_VERTEXAI_EXPRESS_PROJECT_ID, CONNECTION_ZAI_ENDPOINT, CONNECTION_WORKERS_AI_ACCOUNT_ID, CONNECTION_AZURE_OPENAI_DEPLOYMENT_NAME, CONNECTION_AZURE_OPENAI_API_VERSION, CONNECTION_HORDE_MODELS, CONNECTION_HORDE_AUTO_ADJUST_RESPONSE_LENGTH, CONNECTION_HORDE_AUTO_ADJUST_CONTEXT_LENGTH, CONNECTION_HORDE_TRUSTED_WORKERS_ONLY,
];

/**
 * @typedef {object} Connection
 * @property {string | undefined} type `connection/type`; undefined when none is chosen
 * @property {'chat' | 'text' | undefined} mode
 * @property {string} url `connection/url`; '' means the service's default address
 * @property {string} model `connection/model`, else the type's default; '' for none
 * @property {string | null} secret secret id to send: `connection/proxy_password` when set while `connection/url` names a
 *   reverse proxy, else `connection/secret`; null for none
 * @property {boolean} koboldCpp KoboldAI type whose server was last detected as KoboldCpp
 * @property {Readonly<Record<string, unknown>>} values connection setting values by name; read type options with `read(X, values)`
 */

/**
 * @param {Readonly<Record<string, unknown>>} values resolved connection setting values by name
 * @param {(url: string) => boolean | undefined} [koboldCppOf] last KoboldCpp detection result for a URL
 * @returns {Connection}
 */
export function connectionOf(values, koboldCppOf = koboldCppAt) {
    const stated = read(CONNECTION_TYPE, values);
    const type = typeof stated === 'string' && Object.hasOwn(CONNECTION_TYPES, stated) ? stated : undefined;
    const mode = modeOf(type, read(CONNECTION_MODE, values));
    const url = String(read(CONNECTION_URL, values) ?? '');
    const model = String(read(CONNECTION_MODEL, values) ?? '');
    const modelPath = modelPathOf(type, mode);
    const defaultModel = modelPath === undefined ? '' : String(PAGE_DEFAULTS[modelPath] ?? '');
    const chosen = read(CONNECTION_SECRET, values);
    const proxyPassword = read(CONNECTION_PROXY_PASSWORD, values);
    const proxied = type !== undefined && CONNECTION_TYPES[type].proxy === true && url !== '';
    const secret = proxied && typeof proxyPassword === 'string' && proxyPassword !== '' ? proxyPassword : chosen;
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
    // No settings document yet: the user's settings are still in upstream's format.
    return connectionOfUpstream(readAllSettings(directories));
}

/**
 * Reads the connection from upstream-format settings via `connectionOfPage`.
 * @param {Record<string, any>} settings
 * @returns {Connection}
 */
export function connectionOfUpstream(settings) {
    const stated = connectionOfPage(settings);
    return connectionOf(Object.fromEntries(DECLARATIONS.map(({ name }) => [name, Object.hasOwn(stated, name) ? stated[name] : schemaOf(name)?.default])));
}

/**
 * The fields `@st/settings/model-limits` keys its limits on.
 * @param {Connection} connection
 * @returns {import('../packages/features/settings/model-limits.ts').LimitedConnection}
 */
export function limitedConnectionOf(connection) {
    return { api: apiOf(connection) ?? '', source: chatSourceOf(connection) ?? '', model: connection.model, textType: textTypeOf(connection) ?? '', backend: backendOf(connection), mode: connection.mode ?? '' };
}

/**
 * @param {Connection} connection
 * @returns {import('../packages/features/settings/settings-index.js').Backend | ''}
 */
function backendOf(connection) {
    if (connection.koboldCpp) return 'koboldcpp';
    return /** @type {import('../packages/features/settings/settings-index.js').ConnectionType | undefined} */ (connection.type) ?? '';
}

/**
 * Upstream's `main_api` for the connection. KoboldCpp maps to `textgenerationwebui`.
 * @param {Connection} connection
 * @returns {'openai' | 'textgenerationwebui' | 'kobold' | 'novel' | 'koboldhorde' | undefined}
 */
export function apiOf(connection) {
    return /** @type {any} */ (pickersOf(connection.type, connection.mode, connection.koboldCpp).main_api);
}

/**
 * `chat_completion_source`; undefined unless in chat mode.
 * @param {Connection} connection
 * @returns {string | undefined}
 */
export function chatSourceOf(connection) {
    return connection.mode === 'chat' && connection.type !== undefined ? CONNECTION_TYPES[connection.type]?.chat : undefined;
}

/**
 * `textgen_types` value when `apiOf` is `textgenerationwebui` (includes KoboldCpp).
 * @param {Connection} connection
 * @returns {string | undefined}
 */
export function textTypeOf(connection) {
    return apiOf(connection) === 'textgenerationwebui' && connection.type !== undefined ? CONNECTION_TYPES[connection.type]?.text : undefined;
}

/**
 * @param {Connection} connection
 */
export function koboldApiOf(connection) {
    return connection.url === '' ? '' : `${connection.url.replace(/\/+$/, '')}/api`;
}

/**
 * Model for a chat completion request; null for OpenRouter's `OR_Website` (let the site choose).
 * @param {Connection} connection
 * @returns {string | null}
 */
export function chatModelOf(connection) {
    return chatSourceOf(connection) === 'openrouter' && connection.model === 'OR_Website' ? null : connection.model;
}
