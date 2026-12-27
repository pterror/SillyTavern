// Setting declarations live next to the code that reads them. A `settings.js` module exports
// `export const X = setting('<name>', { ...metadata })`; scripts/settings-index.mjs generates settings-index.js,
// collecting all such modules (by path, declarations in module order) into `SETTINGS` and `PLACES`. Declaration
// modules import only this file, so the server and the page (by repository path, as the server serves it) can both
// load them. Setting names are opaque: no code parses them. Metadata types: settings-index.d.ts `SettingData`.
//
// Declarations name nothing of upstream or the page: upstream paths are in packages/features/settings/upstream-paths.js and
// src/settings-model/upstream-files.js, the drawers' element ids in packages/features/settings/drawer-fields.js.

/** @typedef {import('./settings-index.js').Text} Text */
/** @typedef {import('./settings-index.js').Tag} Tag */
/** @typedef {import('./settings-index.js').Control} Control */
/** @typedef {import('./settings-index.js').Option} Option */
/** @typedef {import('./settings-index.js').Source} Source */
/** @typedef {import('./settings-index.js').Link} Link */
/** @typedef {import('./settings-index.js').Backend} Backend */
/** @typedef {import('./settings-index.js').Editor} Editor */
/** @typedef {import('./settings-index.js').SettingData} SettingData */
/** @typedef {import('./settings-index.js').Predicate} Predicate */

// On-screen text: plain words in sentence case, American spelling, no internal terms.
import { text } from '../../protocol/src/text.js';

export { text };

/**
 * Heading of each tag's page or section. Pages are queries over tags: a page is its page tag, a section the page tag
 * and a section tag.
 * @type {Readonly<Record<Tag, Text>>}
 */
export const TAGS = Object.freeze({
    // Connection page: the service, its address, key and model.
    connection: text`Connection`,
    // Response page: how replies are generated.
    response: text`Response`,
    // Prompts page: what is sent besides the chat.
    prompts: text`Prompts`,
    // Formatting page: templates that lay out the prompt and read the reply.
    formatting: text`Formatting`,
    // Lorebooks page: which books are active and how entries activate.
    lorebooks: text`Worlds`,
    // Chat page: sending, editing and reading messages.
    chat: text`Messages`,
    // Appearance page: colors, layout and custom CSS.
    appearance: text`Appearance`,
    // Characters page: the character list and tags.
    characters: text`Characters`,
    // Personas page.
    personas: text`Personas`,
    // Backgrounds page.
    backgrounds: text`Backgrounds`,
    // Regex page: find-and-replace scripts.
    regex: text`Regex`,
    // Connection page: options of the chosen service.
    service: text`Service options`,
    // Connection page: how the model list is shown.
    'model-list': text`Model list`,
    // Response page: context and reply size, and token counting.
    length: text`Length`,
    // Response page: streaming; Chat page: how streamed text appears.
    streaming: text`Streaming`,
    // Response page: samplers.
    sampling: text`Sampling`,
    // Response page, within sampling.
    dry: text`DRY Repetition Penalty`,
    // Response page, within sampling.
    xtc: text`Exclude Top Choices (XTC)`,
    // Response page, within sampling.
    mirostat: text`Mirostat`,
    // Response page, within sampling.
    'dynamic-temperature': text`Dynamic Temperature`,
    // Response page, within sampling.
    smoothing: text`Smooth Sampling`,
    // Response page, within sampling.
    'adaptive-p': text`Adaptive P`,
    // Response page, within sampling.
    'beam-search': text`Beam Search`,
    // Response page, within sampling.
    'contrastive-search': text`Contrastive Search`,
    // Response page: the order samplers run in, and which are shown.
    'sampler-order': text`Sampler Order`,
    // Response page: grammars, schemas, banned tokens, stop strings.
    constraints: text`Constraints`,
    // Response page: biases for or against tokens, which their own editor sets.
    'logit-bias': text`Logit Bias`,
    // Response page: classifier-free guidance.
    guidance: text`CFG`,
    // Response page: asking for reasoning; Formatting page: reading it from replies; Chat page: showing it.
    reasoning: text`Reasoning`,
    // Response page: function calling and web search.
    tools: text`Tools`,
    // Response page: media sent and requested; Chat page: media in messages.
    media: text`Media`,
    // Response page: other request options.
    request: text`Request`,
    // Prompts page: the system prompt and post-history instructions.
    'system-prompt': text`System Prompt`,
    // Prompts page: the prompts sent and their order.
    'prompt-list': text`Prompt list`,
    // Prompts page: prompts for impersonation, nudges and the like.
    'utility-prompts': text`Utility Prompts`,
    // Prompts page and Formatting page: example messages.
    examples: text`Examples`,
    // Formatting page: instruct sequences.
    instruct: text`Instruct Template`,
    // Formatting page: story string and separators.
    'context-template': text`Context Template`,
    // Lorebooks page: what is scanned for keys.
    'lorebook-scan': text`Scanning`,
    // Lorebooks page: how much of the context entries may take.
    'lorebook-budget': text`Budget`,
    // Lorebooks page: entries activating other entries.
    'lorebook-recursion': text`Recursion`,
    // Chat page: swiping replies automatically.
    'auto-swipe': text`Auto-swipe`,
    // Chat page: sounds and media playback.
    sounds: text`Sounds`,
    // Chat page: writing and editing messages.
    editing: text`Editing`,
    // Appearance page.
    colors: text`Colors`,
    // Appearance page.
    layout: text`Layout`,
    // Appearance page.
    'custom-css': text`Custom CSS`,
});

/**
 * The page tags of TAGS, in the order a settings menu lists them. scripts/settings-index.mjs generates the `PageTag`
 * type (page-tags.d.ts) from this list.
 */
export const PAGE_TAGS = Object.freeze(
    /** @type {const} */ ([
        'connection',
        'response',
        'prompts',
        'formatting',
        'lorebooks',
        'chat',
        'appearance',
        'characters',
        'personas',
        'backgrounds',
        'regex',
    ]),
);

/**
 * Display name of each backend.
 * @type {Readonly<Record<import('./settings-index.js').Backend, Text>>}
 */
export const BACKENDS = Object.freeze({
    openai: text`OpenAI`,
    claude: text`Claude`,
    openrouter: text`OpenRouter`,
    ai21: text`AI21`,
    mistralai: text`Mistral AI`,
    cohere: text`Cohere`,
    perplexity: text`Perplexity`,
    groq: text`Groq`,
    chutes: text`Chutes`,
    siliconflow: text`SiliconFlow`,
    minimax: text`MiniMax`,
    electronhub: text`Electron Hub`,
    nanogpt: text`NanoGPT`,
    deepseek: text`DeepSeek`,
    aimlapi: text`AI/ML API`,
    xai: text`xAI`,
    pollinations: text`Pollinations`,
    moonshot: text`Moonshot AI`,
    fireworks: text`Fireworks AI`,
    cometapi: text`CometAPI`,
    google_ai_studio: text`Google AI Studio`,
    vertexai: text`Google Vertex AI`,
    zai: text`Z.AI`,
    workers_ai: text`Cloudflare Workers AI`,
    azure_openai: text`Azure OpenAI`,
    mancer: text`Mancer`,
    togetherai: text`Together AI`,
    infermaticai: text`Infermatic AI`,
    ollama: text`Ollama`,
    vllm: text`vLLM`,
    aphrodite: text`Aphrodite`,
    dreamgen: text`DreamGen`,
    tabby: text`TabbyAPI`,
    llamacpp: text`llama.cpp`,
    text_generation_webui: text`Text Generation WebUI`,
    featherless: text`Featherless`,
    huggingface: text`Hugging Face`,
    openai_compatible: text`OpenAI-compatible`,
    kobold: text`KoboldAI`,
    koboldcpp: text`KoboldCpp`,
    novel: text`NovelAI`,
    horde: text`AI Horde`,
});

/**
 * @param {number} min
 * @param {number} max
 * @param {number} step
 * @param {'context' | 'response'} [limit]
 * @returns {Control}
 */
export const range = (min, max, step, limit) =>
    Object.freeze(limit === undefined ? { kind: 'range', min, max, step } : { kind: 'range', min, max, step, limit });

/**
 * @param {number} min
 * @param {number} [max]
 * @param {number} [step]
 * @returns {Control}
 */
export const number = (min, max, step = 1) =>
    Object.freeze(max === undefined ? { kind: 'number', min, step } : { kind: 'number', min, max, step });

/** @returns {Control} */
export const toggle = () => Object.freeze({ kind: 'toggle' });

/**
 * @param {readonly Option[]} options
 * @returns {Control}
 */
export const choice = (options) => Object.freeze({ kind: 'choice', options: Object.freeze(options) });

/**
 * @param {string | number} value
 * @param {Text} label
 * @param {Text} [help]
 * @param {{ backends?: readonly import('./settings-index.js').Backend[], group?: Text }} [where] `backends`: the
 *   backends the option is offered for; all of the setting's if absent. `group`: the heading it is listed under;
 *   options of one group are declared together.
 * @returns {Option}
 */
export const option = (value, label, help, { backends, group } = {}) =>
    Object.freeze({
        value,
        label,
        ...(help === undefined ? {} : { help }),
        ...(backends === undefined ? {} : { backends: Object.freeze(backends) }),
        ...(group === undefined ? {} : { group }),
    });

/** @returns {Control} */
export const line = () => Object.freeze({ kind: 'text' });

/** @returns {Control} */
export const prompt = () => Object.freeze({ kind: 'prompt' });

/**
 * @param {'json' | 'css' | 'grammar' | 'yaml' | 'tokens'} language
 * @returns {Control}
 */
export const code = (language) => Object.freeze({ kind: 'code', language });

/** @returns {Control} */
export const color = () => Object.freeze({ kind: 'color' });

/** @returns {Control} */
export const list = () => Object.freeze({ kind: 'list' });

/**
 * @param {Source} from
 * @param {{ many?: boolean, slot?: string }} [options] `slot`: for `secrets`, the `SECRET_KEYS` entry
 *   (public/scripts/secrets.js) listed and saved to, instead of the connection type's
 * @returns {Control}
 */
export const pick = (from, { many = false, slot } = {}) =>
    Object.freeze({ kind: 'pick', from, many, ...(slot === undefined ? {} : { slot }) });

/**
 * A page link shown under a setting, for `backends` only if given.
 * @param {Text} label
 * @param {string} url
 * @param {readonly Backend[]} [backends]
 * @returns {Link}
 */
export const link = (label, url, backends) =>
    Object.freeze({ label, url, ...(backends === undefined ? {} : { backends }) });

/**
 * @param {Editor} of
 * @returns {Control}
 */
export const editor = (of) => Object.freeze({ kind: 'editor', of });

/**
 * @typedef {{ readonly kind: 'setting', readonly name: string, readonly schema: SettingData }} SettingDeclaration
 * @typedef {{ readonly kind: 'place', readonly id: string, readonly predicate: Predicate }} PlaceDeclaration
 * @typedef {SettingDeclaration | PlaceDeclaration} Declaration
 */

/**
 * @param {string} name
 * @param {SettingData} schema
 * @returns {SettingDeclaration}
 */
export const setting = (name, schema) => Object.freeze({ kind: /** @type {const} */ ('setting'), name, schema });

/**
 * `values`: by setting name, e.g. resolved settings or a change.
 * @template T
 * @param {SettingDeclaration} declaration
 * @param {Readonly<Record<string, T>>} values
 * @returns {T | undefined}
 */
export const read = (declaration, values) => values[declaration.name];

/**
 * UI location showing the settings whose resolved metadata matches `predicate`.
 * @param {string} id
 * @param {Predicate} predicate
 * @returns {PlaceDeclaration}
 */
export const place = (id, predicate) => Object.freeze({ kind: /** @type {const} */ ('place'), id, predicate });

/**
 * Settings tagged `tag`.
 * @param {Tag} tag
 * @returns {Predicate}
 */
export const tagged = (tag) => Object.freeze({ key: 'tags', contains: tag });

/**
 * Builds `SETTINGS` and `PLACES` in declaration order. An entry may be an array of declarations.
 * @throws on a duplicate setting name or place id.
 * @param {readonly (Declaration | readonly Declaration[])[]} declarations
 */
export function collect(declarations) {
    /** @type {Record<string, SettingData>} */
    const settings = {};
    /** @type {Record<string, Predicate>} */
    const places = {};
    for (const declaration of declarations.flat()) {
        const [into, key, value] =
            declaration.kind === 'setting'
                ? [settings, declaration.name, declaration.schema]
                : [places, declaration.id, declaration.predicate];
        if (Object.hasOwn(into, key)) throw new Error(`collect: duplicate ${declaration.kind} ${key}`);
        /** @type {Record<string, unknown>} */ (into)[key] = value;
    }
    return { SETTINGS: Object.freeze(settings), PLACES: Object.freeze(places) };
}
