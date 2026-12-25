import { createHash } from 'node:crypto';

import { TEXTGEN_TYPES } from './constants.js';
import { setAdditionalHeadersByType } from './additional-headers.js';
import { cleanStatusUrl } from './backend-status.js';
import { fetchLlamaCppProps } from './llamacpp-props.js';
import { textServerOf } from './textgen-backend-resolve.js';
import { bundledStatements } from './bundled-presets.js';
import { MODEL_LEVEL, singleOf } from './settings-cascade.js';
import { PROMPT_LAYOUT } from '../public/scripts/settings.js';

// Model to bundled template matching. By chat template: upstream's `public/scripts/chat-templates.js`
// (`hash_derivations`, `substr_derivations`; removed here in 30791c70c), which named instruct and context templates.
// By model name (BY_NAME): model family naming, for servers that report no chat template. A match also names the
// reasoning template (`REASONING`); system prompts don't depend on the model.

/**
 * Bundled instruct and context template name by SHA-256 of the model's chat template, as llama.cpp reports it
 * (trimmed). Upstream's note on getting a hash: `python -c "import json, hashlib, sys;
 * print(hashlib.sha256(json.load(open('"$MODEL"/tokenizer_config.json'))['chat_template'].encode()).hexdigest())"`.
 * @type {Readonly<Record<string, string>>}
 */
const BY_HASH = Object.freeze({
    // Meta-Llama-3.1-8B-Instruct, Meta-Llama-3.1-70B-Instruct
    'e10ca381b1ccc5cf9db52e371f3b6651576caee0a630b452e2816b2d404d4b65': 'Llama 3 Instruct',
    // Llama-3.2-1B-Instruct, Llama-3.2-3B-Instruct
    '5816fce10444e03c2e9ee1ef8a4a1ea61ae7e69e438613f3b17b69d0426223a4': 'Llama 3 Instruct',
    // Nemotron 70B
    '73e87b1667d87ab7d7b579107f01151b29ce7f3ccdd1018fdc397e78be76219d': 'Llama 3 Instruct',
    // Mistral-Small-Instruct-2409, Mistral-Large-Instruct-2407 (reference: https://github.com/mistralai/mistral-common)
    'e16746b40344d6c5b5265988e0328a0bf7277be86f1c335156eae07e29c82826': 'Mistral V2 & V3',
    // Mistral-7B-Instruct-v0.3
    '26a59556925c987317ce5291811ba3b7f32ec4c647c400c6cc7e3a9993007ba7': 'Mistral V2 & V3',
    // Mistral-Nemo-Instruct-2407
    'e4676cb56dffea7782fd3e2b577cfaf1e123537e6ef49b3ec7caa6c095c62272': 'Mistral V3-Tekken',
    // Mistral-Large-Instruct-2411
    '3c4ad5fa60dd8c7ccdf82fa4225864c903e107728fcaf859fa6052cb80c92ee9': 'Mistral V7',
    // Mistral Small 24B
    '3934d199bfe5b6fab5cba1b5f8ee475e8d5738ac315f21cb09545b4e665cc005': 'Mistral V7',
    // gemma-2-9b-it, gemma-2-27b-it
    'ecd6ae513fe103f0eb62e8ab5bfa8d0fe45c1074fa398b089c93a7e70c15cfd6': 'Gemma 2',
    // gemma-2-2b-it
    '87fa45af6cdc3d6a9e4dd34a0a6848eceaa73a35dcfe976bd2946a5822a38bf3': 'Gemma 2',
    // gemma-3
    '7de1c58e208eda46e9c7f86397df37ec49883aeece39fb961e0a6b24088dd3c4': 'Gemma 2',
    // command-r-08-2024
    '3b54f5c219ae1caa5c0bb2cdc7c001863ca6807cf888e4240e8739fa7eb9e02e': 'Command R',
    // Tulu-3-8B, Tulu-3-70B
    'ac7498a36a719da630e99d48e6ebc4409de85a77556c2b6159eeb735bcbd11df': 'Tulu',
    // DeepSeek V2.5
    '54d400beedcd17f464e10063e0577f6f798fa896266a912d8a366f8a2fcc0bca': 'DeepSeek-V2.5',
    // DeepSeek R1
    'b6835114b7303ddd78919a82e4d9f7d8c26ed0d7dfc36beeb12d524f6144eab1': 'DeepSeek-V2.5',
    // THUDM GLM 4
    '854b703e44ca06bdb196cc471c728d15dbab61e744fe6cdce980086b61646ed1': 'GLM-4',
    // Kimi K2
    'aab20feb9bc6881f941ea649356130ffbc4943b3c2577c0991e1fba90de5a0fc': 'Moonshot AI',
    // gpt-oss (unsloth)
    '70da0d2348e40aaf8dad05f04a316835fd10547bd7e3392ce337e4c79ba91c01': 'OpenAI Harmony',
    // gpt-oss (ggml-org)
    'a4c9919cbbd4acdd51ccffe22da049264b1b73e59055fa58811a99efbd7c8146': 'OpenAI Harmony',
});

/**
 * For a chat template with no hash in BY_HASH: the first entry whose markers all occur in it.
 * @type {readonly (readonly [string, readonly string[]])[]}
 */
const BY_MARKERS = Object.freeze([
    ['Moonshot AI', ['<|im_user|>user<|im_middle|>', '<|im_assistant|>assistant<|im_middle|>', '<|im_end|>']],
    ['OpenAI Harmony', ['<|start|>user<|message|>', '<|start|>assistant<|channel|>final<|message|>', '<|end|>']],
    ['ChatML', ['<|im_start|>user', '<|im_start|>assistant', '<|im_end|>']],
]);

/**
 * Bundled instruct and context template by model name (lowercase), first match: model family naming. A name ending
 * in a digit after a family is a different family (`llama-34b` isn't Llama 3).
 * @type {readonly (readonly [RegExp, string])[]}
 */
const BY_NAME = Object.freeze([
    [/gpt-?oss/, 'OpenAI Harmony'],
    [/llama-?3(?![0-9])/, 'Llama 3 Instruct'],
    [/llama-?4(?![0-9])/, 'Llama 4 Instruct'],
    [/gemma-?4(?![0-9])/, 'Gemma 4'],
    [/gemma/, 'Gemma 2'],
    // Mistral's tokenizer versions: 7B v0.1-v0.3 and Mixtral V1-V3, Nemo V3 Tekken, Large 2411 V7, later models V7
    // Tekken.
    [/mixtral|mistral-?7b/, 'Mistral V2 & V3'],
    [/nemo/, 'Mistral V3-Tekken'],
    [/mistral-?large-?(instruct-?)?2411|pixtral-?large/, 'Mistral V7'],
    [/mistral|magistral|devstral|ministral/, 'Mistral V7-Tekken'],
    [/qwen|qwq/, 'ChatML'],
    [/deepseek/, 'DeepSeek-V2.5'],
    [/glm/, 'GLM-4'],
    [/kimi/, 'Moonshot AI'],
    [/(^|[^a-z])phi/, 'Phi'],
]);

/**
 * Bundled reasoning template of a match not named alike; a match without one gives no reasoning template.
 * @type {Readonly<Record<string, string>>}
 */
const REASONING = Object.freeze({ 'DeepSeek-V2.5': 'DeepSeek' });
/** Models whose ChatML replies reason in `<think>`, as DeepSeek's do. */
const THINKS = /qwq|qwen-?3/;

/**
 * Name of the bundled instruct and context templates matching a model name, or null.
 * @param {string} model a model id or file path
 * @returns {string | null}
 */
export function templateOfModelName(model) {
    const name = model.slice(model.lastIndexOf('/') + 1).toLowerCase();
    return BY_NAME.find(([pattern]) => pattern.test(name))?.[1] ?? null;
}

/** Text completion types whose server reports the model's chat template at `/props`. */
const REPORTS_CHAT_TEMPLATE = Object.freeze([TEXTGEN_TYPES.LLAMACPP, TEXTGEN_TYPES.KOBOLDCPP]);

/**
 * Name of the bundled templates matching a chat template, or null.
 * @param {string} chatTemplate
 * @returns {string | null}
 */
export function templateOfChatTemplate(chatTemplate) {
    if (chatTemplate.trim() === '') return null;
    const hash = createHash('sha256').update(chatTemplate).digest('hex');
    if (Object.hasOwn(BY_HASH, hash)) return BY_HASH[hash];
    return BY_MARKERS.find(([, markers]) => markers.every(marker => chatTemplate.includes(marker)))?.[0] ?? null;
}

/**
 * @typedef {{ type: string, serverUrl: string, model?: string }} TemplateServer `model`: the one asked for at a
 *   llama.cpp router; ignored for other types
 */

/** @type {Map<string, string | null>} chat template by `serverKey`; null if the server reports none */
const chatTemplates = new Map();
/** @type {Map<string, string>} the model a server reported serving, by `serverKey` */
const servedModels = new Map();
let chatTemplatesChanged = 0;

/** @param {TemplateServer} server */
const serverKey = ({ type, serverUrl, model }) => JSON.stringify([type, cleanStatusUrl('textgenerationwebui', serverUrl).replace(/\/+$/, ''), type === TEXTGEN_TYPES.LLAMACPP ? model ?? '' : '']);

/**
 * Records the chat template a server's `/props` reported.
 * @param {TemplateServer} server
 * @param {unknown} chatTemplate `props.chat_template`; not a string means none
 */
export function rememberChatTemplate(server, chatTemplate) {
    const key = serverKey(server);
    // llama.cpp's `/props` has replaced the template's last newline with \0.
    const known = typeof chatTemplate !== 'string' ? null : chatTemplate.endsWith('\u0000') ? `${chatTemplate.slice(0, -1)}\n` : chatTemplate;
    if (chatTemplates.has(key) && chatTemplates.get(key) === known) return;
    chatTemplates.set(key, known);
    chatTemplatesChanged++;
}

/** Bumped whenever a remembered chat template changes, so views depending on the model level can refresh. */
export function chatTemplatesVersion() {
    return chatTemplatesChanged;
}

/**
 * Records the model a status check found the server serving, for servers whose connection names none.
 * @param {TemplateServer} server
 * @param {string | null} model
 */
export function rememberServedModel(server, model) {
    const key = serverKey(server);
    if ((servedModels.get(key) ?? null) === model) return;
    if (model === null) servedModels.delete(key);
    else servedModels.set(key, model);
    chatTemplatesChanged++;
}

export function clearChatTemplateMemory() {
    chatTemplates.clear();
    servedModels.clear();
    chatTemplatesChanged++;
}

/**
 * Asks the server for its chat template unless one is remembered (or `again`). A server that can't be reached is
 * asked again next time.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {TemplateServer & { secretId?: string }} server
 * @param {{ again?: boolean }} [options]
 */
export async function learnChatTemplate(directories, server, { again = false } = {}) {
    if (!REPORTS_CHAT_TEMPLATE.includes(server.type) || !server.serverUrl) return;
    if (!again && chatTemplates.has(serverKey(server))) return;
    /** @type {Record<string, string>} */
    const headers = {};
    setAdditionalHeadersByType(headers, server.type, cleanStatusUrl('textgenerationwebui', server.serverUrl), directories, server.secretId ?? null);
    const model = server.type === TEXTGEN_TYPES.LLAMACPP ? server.model ?? '' : '';
    const props = await fetchLlamaCppProps({ api: 'textgenerationwebui', type: server.type, url: server.serverUrl, model, headers });
    if (props) rememberChatTemplate(server, /** @type {any} */ (props).chat_template);
}

/**
 * The MODEL_LEVEL place for a text completion connection: the bundled instruct, context and reasoning templates its
 * server's chat template matches, else those its model name matches (the connection's, else the one the server
 * reported serving). Null if neither matches.
 * @param {import('./connection.js').Connection} connection
 * @returns {import('./settings-cascade.js').Place | null}
 */
export function modelPlaceOf(connection) {
    const server = textServerOf(connection);
    if (!server) return null;
    const key = serverKey({ ...server, model: connection.model });
    const chatTemplate = chatTemplates.get(key);
    const model = connection.model || servedModels.get(key) || '';
    const name = (typeof chatTemplate === 'string' ? templateOfChatTemplate(chatTemplate) : null) ?? templateOfModelName(model);
    if (name === null) return null;
    const reasoning = Object.hasOwn(REASONING, name) ? REASONING[name] : name === 'ChatML' && THINKS.test(model.toLowerCase()) ? 'DeepSeek' : name;
    const statements = [
        ...bundledStatements('template.instruct', name) ?? [],
        ...bundledStatements('template.context', name) ?? [],
        ...bundledStatements('template.reasoning', reasoning) ?? [],
        // A model needs its markers, not an order of parts.
    ].filter(statement => singleOf(statement) !== PROMPT_LAYOUT.name);
    return statements.length ? { level: MODEL_LEVEL, id: name, statements } : null;
}
