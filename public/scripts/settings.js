import { BACKENDS, choice, code, color, editor, line, link, list, number, option, pick, prompt, range, setting, text, toggle } from '../../packages/features/settings/setting.js';

// Grouped and ordered as upstream's API choice listed them: the chat completion sources (`#chat_completion_source`),
// OpenAI and the OpenAI-compatible first, then the text completion types (`#textgen_type`), then the APIs of their own
// (`#main_api`). OpenRouter and OpenAI-compatible, which do both, are listed once, under chat completion, the default
// mode. `koboldcpp` is no connection type: the `kobold` type covers it, where upstream listed KoboldCpp.
const SERVICE_GROUPS = /** @type {const} */ ([
    [text`Chat completion`, [
        'openai', 'openai_compatible', 'ai21', 'aimlapi', 'azure_openai', 'chutes', 'claude', 'workers_ai', 'cohere',
        'cometapi', 'deepseek', 'electronhub', 'fireworks', 'groq', 'google_ai_studio', 'vertexai', 'mistralai',
        'minimax', 'moonshot', 'nanogpt', 'openrouter', 'perplexity', 'pollinations', 'siliconflow', 'xai', 'zai',
    ]],
    [text`Text completion`, [
        'aphrodite', 'dreamgen', 'featherless', 'huggingface', 'infermaticai', 'kobold', 'llamacpp', 'mancer', 'ollama',
        'tabby', 'text_generation_webui', 'togetherai', 'vllm',
    ]],
    [text`Other`, ['novel', 'horde']],
]);
const SERVICES = SERVICE_GROUPS.flatMap(([group, values]) => values.map((value) => option(value, BACKENDS[value], undefined, { group })));
const SIDES = [option('top', text`Top`), option('bottom', text`Bottom`), option('left', text`Left`), option('right', text`Right`)];

// Setting declarations for the page (see packages/features/settings/setting.js). Declaration order is display order.

// View settings for one character list (character_list, group_candidates, group_members). All are tab-level except
// search_read_progress, which is per user.
// - selection: `{ selecting, queryKey, all, ranges, excludeRanges, include, exclude }`, include/exclude as
//   [avatar, position] pairs; `copied: false` so a tab opened from another starts with no selection.
// - grid: gallery grid layout. search_sort: sort by relevance while searching.
// `sortField` is the default sort_field; group_members uses `member` (order within the group).
const listView = (/** @type {string} */ family, { sortField = 'name' } = {}) => [
    setting(`${family}/search`, { view: true, editsAt: 'first', default: '' }),
    setting(`${family}/search_sort`, { view: true, editsAt: 'first' }),
    setting(`${family}/tag_filters`, { view: true, editsAt: 'first', default: { selected: [], excluded: [] } }),
    setting(`${family}/tag_mode`, { view: true, editsAt: 'first', default: 'and' }),
    setting(`${family}/ranges`, { view: true, editsAt: 'first' }),
    setting(`${family}/folder_case`, { view: true, editsAt: 'first' }),
    setting(`${family}/sort_field`, { view: true, editsAt: 'first', default: sortField }),
    setting(`${family}/sort_order`, { view: true, editsAt: 'first', default: 'asc' }),
    setting(`${family}/sort_rule`, { view: true, editsAt: 'first', default: null }),
    setting(`${family}/random_seed`, { view: true, editsAt: 'first' }),
    setting(`${family}/page`, { view: true, editsAt: 'first' }),
    setting(`${family}/page_size`, { view: true, editsAt: 'first' }),
    setting(`${family}/place`, { view: true, editsAt: 'first' }),
    setting(`${family}/view_id`, { view: true, editsAt: 'first' }),
    setting(`${family}/view_name`, { view: true, editsAt: 'first' }),
    setting(`${family}/view_draft`, { view: true, editsAt: 'first' }),
    setting(`${family}/view_applied`, { view: true, editsAt: 'first' }),
    setting(`${family}/selection`, { view: true, editsAt: 'first', copied: false }),
    setting(`${family}/grid`, { view: true, editsAt: 'first', default: true }),
    setting(`${family}/tag_bar_shown`, { view: true, editsAt: 'first', default: false }),
    setting(`${family}/search_form_visible`, { view: true, editsAt: 'first', default: false }),
    setting(`${family}/search_read_progress`, { view: true, default: [] }),
];

// Protocol or service (CONNECTION_TYPES in public/scripts/connection-settings.js). Maps onto main_api,
// chat_completion_source and the text completion type.
export const CONNECTION_TYPE = setting('connection/type', {
    label: text`Service`,
    control: choice(SERVICES),
    tags: ['connection'],
    links: [
        link(text`AI Horde website`, 'https://aihorde.net/', ['horde']),
        link(text`Privacy statement`, 'https://docs.sillytavern.app/usage/api-connections/horde/', ['horde']),
        link(text`Contribute your idle GPU to the Horde`, 'https://github.com/Haidra-Org/horde-worker-reGen?tab=readme-ov-file#ai-horde-worker-regen', ['horde']),
        link(text`NovelAI setup`, 'https://docs.sillytavern.app/usage/api-connections/novelai/', ['novel']),
        link(text`DreamGen setup`, 'https://docs.sillytavern.app/usage/api-connections/dreamgen/', ['dreamgen']),
        link(text`OpenAI setup`, 'https://docs.sillytavern.app/usage/api-connections/openai/', ['openai']),
        link(text`Mancer`, 'https://mancer.tech/', ['mancer']),
        link(text`Text generation web UI`, 'https://github.com/oobabooga/text-generation-webui', ['text_generation_webui']),
        link(text`vLLM`, 'https://github.com/vllm-project/vllm', ['vllm']),
        link(text`Aphrodite`, 'https://github.com/PygmalionAI/aphrodite-engine', ['aphrodite']),
        link(text`llama.cpp server`, 'https://github.com/ggml-org/llama.cpp/blob/master/README.md#llama-server', ['llamacpp']),
        link(text`Ollama`, 'https://github.com/ollama/ollama', ['ollama']),
        link(text`TabbyAPI`, 'https://github.com/theroyallab/tabbyAPI', ['tabby']),
        link(text`KoboldCpp`, 'https://github.com/LostRuins/koboldcpp', ['kobold', 'koboldcpp']),
    ],
    connection: 'type',
});
// 'chat' or 'text'; only matters for types that support both (`hasModes` in public/scripts/connection-settings.js).
export const CONNECTION_MODE = setting('connection/mode', {
    label: text`Completion`,
    control: choice([
        option('chat', text`Chat completion`),
        option('text', text`Text completion`),
    ]),
    tags: ['connection'],
    backends: ['openrouter', 'openai_compatible'],
    help: text`Only services that offer both use this.`,
    default: 'chat',
    connection: 'mode',
});
// Empty string means the provider's default endpoint. For KoboldAI, the URL without its `/api` suffix. `backends`: the
// types `connectionPage` (public/scripts/connection-settings.js) has a URL path for in some mode.
export const CONNECTION_URL = setting('connection/url', {
    label: text`Server address`,
    control: line(),
    tags: ['connection'],
    backends: [
        'openai', 'claude', 'openrouter', 'ai21', 'mistralai', 'cohere', 'perplexity', 'groq', 'chutes', 'siliconflow',
        'minimax', 'electronhub', 'nanogpt', 'deepseek', 'aimlapi', 'xai', 'pollinations', 'moonshot', 'fireworks',
        'cometapi', 'google_ai_studio', 'vertexai', 'zai', 'workers_ai', 'azure_openai', 'ollama', 'vllm', 'aphrodite',
        'tabby', 'llamacpp', 'text_generation_webui', 'huggingface', 'openai_compatible', 'kobold', 'koboldcpp',
    ],
    help: text`Leave empty for the service’s own address.`,
    default: '',
    connection: 'url',
});
// Secret id to send; empty string sends no key.
export const CONNECTION_SECRET = setting('connection/secret', {
    label: text`API key`,
    control: pick('secrets'),
    tags: ['connection'],
    links: [
        link(text`Get an API key`, 'https://aihorde.net/register', ['horde']),
        link(text`Get an API key`, 'https://openrouter.ai/keys/', ['openrouter']),
        link(text`View remaining credits`, 'https://openrouter.ai/settings/credits', ['openrouter']),
        link(text`Get an API key`, 'https://console.anthropic.com/account/keys', ['claude']),
        link(text`View API usage`, 'https://platform.openai.com/account/usage', ['openai']),
        link(text`View remaining credits`, 'https://playground.electronhub.ai/console', ['electronhub']),
        link(text`View billing and balance`, 'https://chutes.ai/app/api/billing-balance', ['chutes']),
        link(text`View remaining credits`, 'https://nano-gpt.com/balance', ['nanogpt']),
        link(text`Get an API key`, 'https://dash.cloudflare.com/?to=/:account/ai/workers-ai/api-quick-start', ['workers_ai']),
        link(text`Get an API key`, 'https://api.cometapi.com/', ['cometapi']),
        link(text`Get an API key`, 'https://console.x.ai/', ['xai']),
        link(text`Get an API key`, 'https://enter.pollinations.ai/', ['pollinations']),
        link(text`Get an API key`, 'https://platform.moonshot.ai/console/api-keys', ['moonshot']),
        link(text`Get an API key`, 'https://z.ai/manage-apikey/apikey-list', ['zai']),
    ],
    default: '',
    connection: 'secret',
});
// Secret id sent instead of `connection/secret` while `connection/url` names a reverse proxy (`proxy` in
// CONNECTION_TYPES, public/scripts/connection-settings.js). A proxy preset states it with `connection/url`.
export const CONNECTION_PROXY_PASSWORD = setting('connection/proxy_password', {
    label: text`Proxy password`,
    control: pick('secrets', { slot: 'api_key_proxy' }),
    tags: ['connection', 'service'],
    backends: ['openai', 'claude', 'mistralai', 'google_ai_studio', 'vertexai', 'deepseek', 'xai', 'zai', 'moonshot'],
    help: text`Sent instead of the API key while a proxy address is set.`,
    default: '',
    connection: 'option',
});
// Empty means the type's default model, given per page path in PAGE_DEFAULTS (public/scripts/upstream-paths.js).
// `backends`: the types `modelPathOf` (public/scripts/connection-settings.js) has a path for in some mode.
export const CONNECTION_MODEL = setting('connection/model', {
    label: text`Model`,
    control: pick('models'),
    tags: ['connection'],
    links: [
        link(text`NovelAI models`, 'https://docs.sillytavern.app/usage/api-connections/novelai/#models', ['novel']),
        link(text`Featherless models`, 'https://featherless.ai/models/', ['featherless']),
    ],
    backends: [
        'openai', 'claude', 'openrouter', 'ai21', 'mistralai', 'cohere', 'perplexity', 'groq', 'chutes', 'siliconflow',
        'minimax', 'electronhub', 'nanogpt', 'deepseek', 'aimlapi', 'xai', 'pollinations', 'moonshot', 'fireworks',
        'cometapi', 'google_ai_studio', 'vertexai', 'zai', 'workers_ai', 'azure_openai', 'mancer', 'togetherai',
        'infermaticai', 'ollama', 'vllm', 'aphrodite', 'dreamgen', 'tabby', 'llamacpp', 'text_generation_webui',
        'featherless', 'openai_compatible', 'novel',
    ],
    help: text`Leave empty for the service’s default model.`,
    default: '',
    connection: 'model',
});
export const CONNECTION_BYPASS_STATUS_CHECK = setting('connection/bypass_status_check', {
    label: text`Skip the status check`,
    control: toggle(),
    tags: ['connection', 'service'],
    default: false,
    connection: 'option',
});
export const CONNECTION_PROMPT_POST_PROCESSING = setting('connection/prompt_post_processing', {
    label: text`Prompt processing`,
    control: choice([
        option('', text`None`),
        option('merge_tools', text`Merge messages in a row from the same role, keep tools`),
        option('semi_tools', text`Alternate roles, keep tools`),
        option('strict_tools', text`User first, alternate roles, keep tools`),
        option('merge', text`Merge messages in a row from the same role, no tools`),
        option('semi', text`Alternate roles, no tools`),
        option('strict', text`User first, alternate roles, no tools`),
        option('single', text`One user message, no tools`),
    ]),
    tags: ['connection', 'service'],
    links: [
        link(text`About prompt processing`, 'https://docs.sillytavern.app/usage/api-connections/openai/#prompt-post-processing'),
    ],
    help: text`Reshapes the messages before they are sent, for services that need it.`,
    default: '',
    connection: 'option',
});
export const CONNECTION_OPENROUTER_USE_FALLBACK = setting('connection/openrouter/use_fallback', {
    label: text`Fall back to other models`,
    control: toggle(),
    tags: ['connection', 'service'],
    backends: ['openrouter'],
    default: false,
    connection: 'option',
});
export const CONNECTION_OPENROUTER_PROVIDERS = setting('connection/openrouter/providers', {
    label: text`Providers`,
    control: pick('openrouter-providers', { many: true }),
    tags: ['connection', 'service'],
    backends: ['openrouter'],
    help: text`Providers to try, in order.`,
    default: [],
    connection: 'option',
});
export const CONNECTION_OPENROUTER_QUANTIZATIONS = setting('connection/openrouter/quantizations', {
    label: text`Quantizations`,
    control: pick('openrouter-quantizations', { many: true }),
    tags: ['connection', 'service'],
    backends: ['openrouter'],
    default: [],
    connection: 'option',
});
export const CONNECTION_OPENROUTER_ALLOW_FALLBACKS = setting('connection/openrouter/allow_fallbacks', {
    label: text`Allow other providers`,
    control: toggle(),
    tags: ['connection', 'service'],
    backends: ['openrouter'],
    default: true,
    connection: 'option',
});
export const CONNECTION_OPENROUTER_MIDDLEOUT = setting('connection/openrouter/middleout', {
    label: text`Compress long prompts`,
    control: choice([
        option('auto', text`Automatic`),
        option('on', text`Allow`),
        option('off', text`Forbid`),
    ]),
    tags: ['connection', 'service'],
    backends: ['openrouter'],
    default: 'on',
    connection: 'option',
});
// Provider region/host selector; ignored when `connection/url` is set.
export const CONNECTION_SILICONFLOW_ENDPOINT = setting('connection/siliconflow/endpoint', {
    label: text`Region`,
    control: choice([
        option('global', text`Global`),
        option('cn', text`China`),
    ]),
    tags: ['connection', 'service'],
    backends: ['siliconflow'],
    default: 'global',
    connection: 'option',
});
export const CONNECTION_MINIMAX_ENDPOINT = setting('connection/minimax/endpoint', {
    label: text`Region`,
    control: choice([
        option('global', text`Global`),
        option('cn', text`China`),
    ]),
    tags: ['connection', 'service'],
    backends: ['minimax'],
    default: 'global',
    connection: 'option',
});
export const CONNECTION_NANOGPT_PROVIDER = setting('connection/nanogpt/provider', {
    label: text`Provider`,
    control: pick('nanogpt-providers'),
    tags: ['connection', 'service'],
    backends: ['nanogpt'],
    default: '',
    connection: 'option',
});
export const CONNECTION_NANOGPT_PAYG_OVERRIDE = setting('connection/nanogpt/payg_override', {
    label: text`Pay as you go`,
    control: toggle(),
    tags: ['connection', 'service'],
    backends: ['nanogpt'],
    help: text`Pay per request even with a subscription.`,
    default: false,
    connection: 'option',
});
export const CONNECTION_POLLINATIONS_ENDPOINT = setting('connection/pollinations/endpoint', {
    label: text`Access`,
    control: choice([
        option('anonymous', text`Anonymous`),
        option('authenticated', text`With an API key`),
    ]),
    tags: ['connection', 'service'],
    backends: ['pollinations'],
    default: 'authenticated',
    connection: 'option',
});
export const CONNECTION_OPENAI_COMPATIBLE_INCLUDE_BODY = setting('connection/openai_compatible/include_body', {
    label: text`Extra request fields`,
    control: code('yaml'),
    tags: ['connection', 'service'],
    backends: ['openai_compatible'],
    default: '',
    connection: 'option',
});
export const CONNECTION_OPENAI_COMPATIBLE_EXCLUDE_BODY = setting('connection/openai_compatible/exclude_body', {
    label: text`Removed request fields`,
    control: code('yaml'),
    tags: ['connection', 'service'],
    backends: ['openai_compatible'],
    default: '',
    connection: 'option',
});
export const CONNECTION_OPENAI_COMPATIBLE_INCLUDE_HEADERS = setting('connection/openai_compatible/include_headers', {
    label: text`Extra request headers`,
    control: code('yaml'),
    tags: ['connection', 'service'],
    backends: ['openai_compatible'],
    default: '',
    connection: 'option',
});
export const CONNECTION_VERTEXAI_AUTH_MODE = setting('connection/vertexai/auth_mode', {
    label: text`Sign-in`,
    control: choice([
        option('express', text`Express mode, with an API key`),
        option('full', text`Service account`),
    ]),
    tags: ['connection', 'service'],
    links: [
        link(text`Express mode`, 'https://cloud.google.com/vertex-ai/generative-ai/docs/start/express-mode/overview'),
        link(text`Service account sign-in`, 'https://cloud.google.com/vertex-ai/docs/authentication'),
    ],
    backends: ['vertexai'],
    default: 'express',
    connection: 'option',
});
export const CONNECTION_VERTEXAI_REGION = setting('connection/vertexai/region', {
    label: text`Region`,
    control: line(),
    tags: ['connection', 'service'],
    links: [
        link(text`Regions and their models`, 'https://cloud.google.com/vertex-ai/generative-ai/docs/learn/locations'),
    ],
    backends: ['vertexai'],
    default: 'us-central1',
    connection: 'option',
});
export const CONNECTION_VERTEXAI_EXPRESS_PROJECT_ID = setting('connection/vertexai/express_project_id', {
    label: text`Project`,
    control: line(),
    tags: ['connection', 'service'],
    backends: ['vertexai'],
    default: '',
    connection: 'option',
});
export const CONNECTION_ZAI_ENDPOINT = setting('connection/zai/endpoint', {
    label: text`Plan`,
    control: choice([
        option('common', text`General`),
        option('coding', text`Coding`),
    ]),
    tags: ['connection', 'service'],
    backends: ['zai'],
    default: 'common',
    connection: 'option',
});
export const CONNECTION_WORKERS_AI_ACCOUNT_ID = setting('connection/workers_ai/account_id', {
    label: text`Account`,
    control: line(),
    tags: ['connection', 'service'],
    links: [
        link(text`Find your account ID`, 'https://dash.cloudflare.com/?to=/:account/workers-and-pages'),
    ],
    backends: ['workers_ai'],
    default: '',
    connection: 'option',
});
export const CONNECTION_AZURE_OPENAI_DEPLOYMENT_NAME = setting('connection/azure_openai/deployment_name', {
    label: text`Deployment`,
    control: line(),
    tags: ['connection', 'service'],
    backends: ['azure_openai'],
    default: '',
    connection: 'option',
});
export const CONNECTION_AZURE_OPENAI_API_VERSION = setting('connection/azure_openai/api_version', {
    label: text`API version`,
    control: line(),
    tags: ['connection', 'service'],
    backends: ['azure_openai'],
    default: '2024-02-15-preview',
    connection: 'option',
});
// Separate from `connection/model` because Horde takes a list of models.
export const CONNECTION_HORDE_MODELS = setting('connection/horde/models', {
    label: text`Models`,
    control: pick('horde-models', { many: true }),
    tags: ['connection', 'service'],
    backends: ['horde'],
    default: [],
    connection: 'option',
});
export const CONNECTION_HORDE_AUTO_ADJUST_RESPONSE_LENGTH = setting('connection/horde/auto_adjust_response_length', {
    label: text`Fit the response length to the workers`,
    control: toggle(),
    tags: ['connection', 'service'],
    backends: ['horde'],
    default: true,
    connection: 'option',
});
export const CONNECTION_HORDE_AUTO_ADJUST_CONTEXT_LENGTH = setting('connection/horde/auto_adjust_context_length', {
    label: text`Fit the context length to the workers`,
    control: toggle(),
    tags: ['connection', 'service'],
    backends: ['horde'],
    default: false,
    connection: 'option',
});
export const CONNECTION_HORDE_TRUSTED_WORKERS_ONLY = setting('connection/horde/trusted_workers_only', {
    label: text`Trusted workers only`,
    control: toggle(),
    tags: ['connection', 'service'],
    backends: ['horde'],
    default: false,
    connection: 'option',
});
export const CHAT_GROUP_MODELS = setting('chat/group_models', {
    label: text`Group models by vendor`,
    control: toggle(),
    tags: ['connection', 'model-list'],
    mode: 'chat',
    default: false,
});
export const CHAT_SORT_MODELS = setting('chat/sort_models', {
    label: text`Sort models`,
    control: choice([
        option('alphabetically', text`Alphabetically`),
        option('pricing.prompt', text`Cheapest prompts`),
        option('pricing.completion', text`Cheapest replies`),
        option('context_length', text`Context size`),
    ]),
    tags: ['connection', 'model-list'],
    mode: 'chat',
    default: 'alphabetically',
});
export const CHAT_SHOW_EXTERNAL_MODELS = setting('chat/show_external_models', {
    label: text`Show models from other services`,
    control: toggle(),
    tags: ['connection', 'model-list'],
    mode: 'chat',
    default: false,
});
export const AMOUNT_GEN = setting('amount_gen', {
    label: text`Response length`,
    control: range(16, 2048, 1, 'response'),
    tags: ['response', 'length'],
    mode: 'text',
    unit: text`tokens`,
    default: 80,
});
export const TEXT_STREAMING = setting('text/streaming', {
    label: text`Stream the reply`,
    control: toggle(),
    tags: ['response', 'streaming'],
    backends: ['openrouter', 'mancer', 'togetherai', 'infermaticai', 'ollama', 'vllm', 'aphrodite', 'dreamgen', 'tabby', 'llamacpp', 'text_generation_webui', 'featherless', 'huggingface', 'openai_compatible', 'koboldcpp'],
    mode: 'text',
    default: false,
});
export const KOBOLD_STREAMING = setting('kobold/streaming', {
    label: text`Stream the reply`,
    control: toggle(),
    tags: ['response', 'streaming'],
    backends: ['kobold'],
    mode: 'text',
    default: false,
});
export const NOVEL_STREAMING = setting('novel/streaming', {
    label: text`Stream the reply`,
    control: toggle(),
    tags: ['response', 'streaming'],
    backends: ['novel'],
    mode: 'text',
    default: false,
});
export const MAX_CONTEXT = setting('max_context', {
    label: text`Context size`,
    control: range(512, 8192, 64, 'context'),
    tags: ['response', 'length'],
    mode: 'text',
    unit: text`tokens`,
    default: 2048,
});
export const MAX_CONTEXT_UNLOCKED = setting('max_context_unlocked', {
    label: text`Allow a larger context`,
    control: toggle(),
    tags: ['response', 'length'],
    mode: 'text',
    help: text`Only if the model supports more than 8192 tokens.`,
    default: false,
});
export const CHAT_MAX_CONTEXT_UNLOCKED = setting('chat/max_context_unlocked', {
    label: text`Allow a larger context`,
    control: toggle(),
    tags: ['response', 'length'],
    mode: 'chat',
    help: text`Lifts the model’s limit on the context size.`,
    default: false,
});
export const CHAT_OPENAI_MAX_CONTEXT = setting('chat/openai_max_context', {
    label: text`Context size`,
    control: range(512, 4095, 1),
    tags: ['response', 'length'],
    mode: 'chat',
    unit: text`tokens`,
    default: 4095,
});
export const CHAT_OPENAI_MAX_TOKENS = setting('chat/openai_max_tokens', {
    label: text`Response length`,
    control: number(1, 128000),
    tags: ['response', 'length'],
    mode: 'chat',
    unit: text`tokens`,
    default: 300,
});
export const CHAT_N = setting('chat/n', {
    label: text`Replies per request`,
    control: number(1),
    tags: ['response', 'request'],
    backends: ['openai', 'aimlapi', 'xai', 'moonshot', 'azure_openai', 'openai_compatible'],
    mode: 'chat',
    help: text`Each extra reply becomes a swipe.`,
    default: 1,
});
export const CHAT_STREAM_OPENAI = setting('chat/stream_openai', {
    label: text`Stream the reply`,
    control: toggle(),
    tags: ['response', 'streaming'],
    mode: 'chat',
    help: text`Shows the reply as it is written.`,
    default: false,
});
export const CHAT_TEMPERATURE = setting('chat/temperature', {
    label: text`Temperature`,
    control: range(0, 2, 0.01),
    tags: ['response', 'sampling'],
    backends: ['openai', 'claude', 'openrouter', 'ai21', 'mistralai', 'cohere', 'perplexity', 'groq', 'chutes', 'siliconflow', 'minimax', 'electronhub', 'nanogpt', 'deepseek', 'aimlapi', 'xai', 'pollinations', 'moonshot', 'fireworks', 'cometapi', 'google_ai_studio', 'vertexai', 'zai', 'workers_ai', 'azure_openai', 'openai_compatible'],
    mode: 'chat',
    help: text`Higher is more random.`,
    default: 1,
});
export const CHAT_FREQUENCY_PENALTY = setting('chat/frequency_penalty', {
    label: text`Frequency penalty`,
    control: range(-2, 2, 0.01),
    tags: ['response', 'sampling'],
    backends: ['openai', 'openrouter', 'mistralai', 'cohere', 'perplexity', 'groq', 'chutes', 'siliconflow', 'electronhub', 'nanogpt', 'deepseek', 'aimlapi', 'xai', 'pollinations', 'moonshot', 'fireworks', 'cometapi', 'workers_ai', 'azure_openai', 'openai_compatible'],
    mode: 'chat',
    help: text`Discourages words the more often they were used.`,
    default: 0,
});
export const CHAT_PRESENCE_PENALTY = setting('chat/presence_penalty', {
    label: text`Presence penalty`,
    control: range(-2, 2, 0.01),
    tags: ['response', 'sampling'],
    backends: ['openai', 'openrouter', 'mistralai', 'cohere', 'perplexity', 'groq', 'chutes', 'siliconflow', 'electronhub', 'nanogpt', 'deepseek', 'aimlapi', 'xai', 'pollinations', 'moonshot', 'fireworks', 'cometapi', 'workers_ai', 'azure_openai', 'openai_compatible'],
    mode: 'chat',
    help: text`Discourages words that were used at all.`,
    default: 0,
});
export const CHAT_TOP_K = setting('chat/top_k', {
    label: text`Top K`,
    control: range(0, 500, 1),
    tags: ['response', 'sampling'],
    backends: ['claude', 'openrouter', 'cohere', 'perplexity', 'chutes', 'electronhub', 'nanogpt', 'aimlapi', 'google_ai_studio', 'vertexai', 'workers_ai'],
    mode: 'chat',
    help: text`Picks only from this many likeliest words. 0 turns it off.`,
    default: 0,
});
export const CHAT_TOP_P = setting('chat/top_p', {
    label: text`Top P`,
    control: range(0, 1, 0.01),
    tags: ['response', 'sampling'],
    backends: ['openai', 'claude', 'openrouter', 'ai21', 'mistralai', 'cohere', 'perplexity', 'groq', 'chutes', 'siliconflow', 'minimax', 'electronhub', 'nanogpt', 'deepseek', 'aimlapi', 'xai', 'pollinations', 'moonshot', 'fireworks', 'cometapi', 'google_ai_studio', 'vertexai', 'zai', 'workers_ai', 'azure_openai', 'openai_compatible'],
    mode: 'chat',
    help: text`Picks only from the likeliest words that add up to this share. 1 turns it off.`,
    default: 1,
});
export const CHAT_REPETITION_PENALTY = setting('chat/repetition_penalty', {
    label: text`Repetition penalty`,
    control: range(1, 2, 0.01),
    tags: ['response', 'sampling'],
    backends: ['openrouter', 'chutes', 'nanogpt', 'workers_ai'],
    mode: 'chat',
    help: text`Discourages repeating words. 1 turns it off.`,
    default: 1,
});
export const CHAT_MIN_P = setting('chat/min_p', {
    label: text`Min P`,
    control: range(0, 1, 0.001),
    tags: ['response', 'sampling'],
    backends: ['openrouter', 'chutes', 'nanogpt'],
    mode: 'chat',
    help: text`Leaves out words much less likely than the likeliest. 0 turns it off.`,
    default: 0,
});
export const CHAT_TOP_A = setting('chat/top_a', {
    label: text`Top A`,
    control: range(0, 1, 0.001),
    tags: ['response', 'sampling'],
    backends: ['openrouter', 'nanogpt'],
    mode: 'chat',
    help: text`0 turns it off.`,
    default: 0,
});
export const CHAT_IMPERSONATION_PROMPT = setting('chat/impersonation_prompt', {
    label: text`Impersonation`,
    control: prompt(),
    tags: ['prompts', 'utility-prompts'],
    mode: 'chat',
    help: text`Sent when you ask the model to write your message.`,
    default: '[Write your next reply from the point of view of {{user}}, using the chat history so far as a guideline for the writing style of {{user}}. Don\'t write as {{char}} or system. Don\'t describe actions of {{char}}.]',
});
export const CHAT_WI_FORMAT = setting('chat/wi_format', {
    label: text`Lorebook entries`,
    control: prompt(),
    tags: ['prompts', 'utility-prompts'],
    mode: 'chat',
    help: text`Wraps the active lorebook entries. {{worldInfo}} marks where they go.`,
    default: '{{worldInfo}}',
});
export const CHAT_GROUP_NUDGE_PROMPT = setting('chat/group_nudge_prompt', {
    label: text`Group nudge`,
    control: prompt(),
    tags: ['prompts', 'utility-prompts'],
    mode: 'chat',
    help: text`Sent last in a group chat to pick who replies.`,
    default: '[Write the next reply only as {{char}}.]',
});
export const CHAT_NEW_GROUP_CHAT_PROMPT = setting('chat/new_group_chat_prompt', {
    label: text`New group chat`,
    control: prompt(),
    tags: ['prompts', 'utility-prompts'],
    mode: 'chat',
    help: text`Starts the chat history of a group chat.`,
    default: '[Start a new group chat. Group members: {{group}}]',
});
export const CHAT_CONTINUE_NUDGE_PROMPT = setting('chat/continue_nudge_prompt', {
    label: text`Continue nudge`,
    control: prompt(),
    tags: ['prompts', 'utility-prompts'],
    mode: 'chat',
    help: text`Sent last when you continue a message.`,
    default: '[Continue your last message without repeating its original content.]',
});
export const CHAT_SEND_IF_EMPTY = setting('chat/send_if_empty', {
    label: text`Empty message`,
    control: prompt(),
    tags: ['prompts', 'utility-prompts'],
    mode: 'chat',
    help: text`Sent in place of a message you send empty.`,
    default: '',
});
export const CHAT_SEED = setting('chat/seed', {
    label: text`Seed`,
    control: number(-1, 2147483647),
    tags: ['response', 'request'],
    backends: ['openai', 'openrouter', 'mistralai', 'cohere', 'groq', 'chutes', 'electronhub', 'nanogpt', 'aimlapi', 'xai', 'pollinations', 'google_ai_studio', 'vertexai', 'workers_ai', 'azure_openai', 'openai_compatible'],
    mode: 'chat',
    help: text`The same seed gives the same reply. -1 picks one at random.`,
    default: -1,
});
export const CHAT_NAMES_BEHAVIOR = setting('chat/names_behavior', {
    label: text`Character names`,
    control: choice([
        option('none', text`None`, text`Never adds names. Groups may suffer.`),
        option('default', text`Groups and past personas`, text`Adds names in groups and for past personas.`),
        option('completion', text`In the message data`, text`Sends names apart from the text. Only Latin letters, digits and underscores.`),
        option('content', text`In the message text`, text`Starts each message with its sender’s name.`),
    ]),
    tags: ['response', 'request'],
    mode: 'chat',
    help: text`Helps the model tell who said what.`,
    default: 'default',
});
export const CHAT_CONTINUE_POSTFIX = setting('chat/continue_postfix', {
    label: text`Continue with`,
    control: choice([
        option('', text`Nothing`),
        option(' ', text`A space`),
        option('\n', text`A new line`),
        option('\n\n', text`An empty line`),
    ]),
    tags: ['response', 'request'],
    mode: 'chat',
    help: text`Put between a continued message and its new text.`,
    default: ' ',
});
export const CHAT_CONTINUE_PREFILL = setting('chat/continue_prefill', {
    label: text`Continue as the character`,
    control: toggle(),
    tags: ['response', 'request'],
    mode: 'chat',
    help: text`Sends the message being continued as the character’s, rather than asking to continue it.`,
    default: false,
});
export const CHAT_SQUASH_SYSTEM_MESSAGES = setting('chat/squash_system_messages', {
    label: text`Merge system messages`,
    control: toggle(),
    tags: ['response', 'request'],
    mode: 'chat',
    help: text`Merges system messages in a row into one, except examples.`,
    default: false,
});
export const CHAT_USE_SYSPROMPT = setting('chat/use_sysprompt', {
    label: text`Send the system prompt`,
    control: toggle(),
    tags: ['prompts', 'system-prompt'],
    backends: ['claude', 'google_ai_studio', 'vertexai'],
    mode: 'chat',
    help: text`Off puts it at the start of the first user message.`,
    default: false,
});
export const CHAT_ENABLE_WEB_SEARCH = setting('chat/enable_web_search', {
    label: text`Web search`,
    control: toggle(),
    tags: ['response', 'tools'],
    backends: ['claude', 'openrouter', 'chutes', 'electronhub', 'nanogpt', 'aimlapi', 'google_ai_studio', 'vertexai'],
    mode: 'chat',
    help: text`Lets the model search the web, where the service offers it. OpenRouter charges for each search.`,
    default: false,
});
export const CHAT_FUNCTION_CALLING = setting('chat/function_calling', {
    label: text`Tools`,
    control: toggle(),
    tags: ['response', 'tools'],
    backends: ['openai', 'claude', 'openrouter', 'ai21', 'mistralai', 'cohere', 'groq', 'chutes', 'siliconflow', 'minimax', 'electronhub', 'nanogpt', 'deepseek', 'aimlapi', 'xai', 'pollinations', 'moonshot', 'fireworks', 'cometapi', 'google_ai_studio', 'vertexai', 'zai', 'workers_ai', 'azure_openai', 'openai_compatible'],
    mode: 'chat',
    help: text`Lets the model call tools. Not with prompt processing that drops tools.`,
    default: false,
});
export const CHAT_TOOL_CALL_RECURSE_LIMIT = setting('chat/tool_call_recurse_limit', {
    label: text`Tool calls per reply`,
    control: range(1, 50, 1),
    tags: ['response', 'tools'],
    backends: ['openai', 'claude', 'openrouter', 'ai21', 'mistralai', 'cohere', 'groq', 'chutes', 'siliconflow', 'minimax', 'electronhub', 'nanogpt', 'deepseek', 'aimlapi', 'xai', 'pollinations', 'moonshot', 'fireworks', 'cometapi', 'google_ai_studio', 'vertexai', 'zai', 'workers_ai', 'azure_openai', 'openai_compatible'],
    mode: 'chat',
    default: 5,
});
export const CHAT_TOOL_REASONING_MODE = setting('chat/tool_reasoning_mode', {
    label: text`Reasoning with tools`,
    control: choice([
        option('disabled', text`Don’t send`),
        option('since_last_user', text`Since your last message`),
        option('active_chain', text`During a chain of tool calls`),
    ]),
    tags: ['response', 'tools'],
    backends: ['openrouter', 'openai_compatible'],
    mode: 'chat',
    help: text`Sends earlier reasoning back with tool results. Needs model reasoning on.`,
    default: 'disabled',
});
export const CHAT_MEDIA_INLINING = setting('chat/media_inlining', {
    label: text`Send attached media`,
    control: toggle(),
    tags: ['response', 'media'],
    backends: ['openai', 'claude', 'openrouter', 'mistralai', 'cohere', 'chutes', 'siliconflow', 'electronhub', 'nanogpt', 'aimlapi', 'xai', 'pollinations', 'moonshot', 'cometapi', 'google_ai_studio', 'vertexai', 'zai', 'workers_ai', 'azure_openai', 'openai_compatible'],
    mode: 'chat',
    help: text`Where the model supports it. Videos up to 20 MB and one minute, audio up to 20 MB.`,
    default: true,
});
export const CHAT_INLINE_IMAGE_QUALITY = setting('chat/inline_image_quality', {
    label: text`Image quality`,
    control: choice([
        option('auto', text`Automatic`),
        option('low', text`Low`),
        option('high', text`High`),
    ]),
    tags: ['response', 'media'],
    backends: ['openai', 'openrouter', 'mistralai', 'cohere', 'chutes', 'siliconflow', 'electronhub', 'nanogpt', 'aimlapi', 'xai', 'pollinations', 'moonshot', 'cometapi', 'google_ai_studio', 'vertexai', 'zai', 'workers_ai', 'azure_openai', 'openai_compatible'],
    mode: 'chat',
    default: 'auto',
});
export const CHAT_REQUEST_IMAGES = setting('chat/request_images', {
    label: text`Ask for images`,
    control: toggle(),
    tags: ['response', 'media'],
    backends: ['google_ai_studio', 'vertexai'],
    mode: 'chat',
    help: text`Lets the model reply with images. Not with tools, web search or a system prompt.`,
    default: false,
});
export const CHAT_REQUEST_IMAGE_RESOLUTION = setting('chat/request_image_resolution', {
    label: text`Image resolution`,
    control: choice([
        option('', text`Automatic`),
        option('1K', text`1K`),
        option('2K', text`2K`),
        option('4K', text`4K`),
    ]),
    tags: ['response', 'media'],
    backends: ['google_ai_studio', 'vertexai'],
    mode: 'chat',
    default: '',
});
export const CHAT_REQUEST_IMAGE_ASPECT_RATIO = setting('chat/request_image_aspect_ratio', {
    label: text`Image shape`,
    control: choice([
        option('', text`Automatic`),
        option('1:1', text`1:1`),
        option('9:16', text`9:16`),
        option('16:9', text`16:9`),
        option('3:4', text`3:4`),
        option('4:3', text`4:3`),
        option('3:2', text`3:2`),
        option('2:3', text`2:3`),
        option('5:4', text`5:4`),
        option('4:5', text`4:5`),
        option('21:9', text`21:9`),
    ]),
    tags: ['response', 'media'],
    backends: ['google_ai_studio', 'vertexai'],
    mode: 'chat',
    default: '',
});
export const CHAT_SHOW_THOUGHTS = setting('chat/show_thoughts', {
    label: text`Ask for reasoning`,
    control: toggle(),
    tags: ['response', 'reasoning'],
    backends: ['claude', 'openrouter', 'mistralai', 'chutes', 'electronhub', 'nanogpt', 'deepseek', 'aimlapi', 'xai', 'pollinations', 'moonshot', 'fireworks', 'cometapi', 'google_ai_studio', 'vertexai', 'zai', 'workers_ai', 'azure_openai', 'openai_compatible'],
    mode: 'chat',
    help: text`Asks the model for its reasoning. On most services this only shows or hides it.`,
    default: true,
});
export const CHAT_REASONING_EFFORT = setting('chat/reasoning_effort', {
    label: text`Reasoning effort`,
    control: choice([
        option('auto', text`Automatic`),
        // Backends whose request can turn reasoning off for at least some models (src/chat-completion-generation-data.js
        // `getReasoningEffort` and the senders in src/endpoints/backends/chat-completions.js); the others get `min`.
        option('off', text`Off`, text`Models that always reason use their lowest effort.`, {
            backends: ['openai', 'azure_openai', 'claude', 'openrouter', 'nanogpt', 'deepseek', 'google_ai_studio', 'vertexai', 'openai_compatible'],
        }),
        option('min', text`Minimum`),
        option('low', text`Low`),
        option('medium', text`Medium`),
        option('high', text`High`),
        option('max', text`Maximum`),
    ]),
    tags: ['response', 'reasoning'],
    backends: ['openai', 'claude', 'openrouter', 'perplexity', 'chutes', 'electronhub', 'nanogpt', 'deepseek', 'aimlapi', 'xai', 'pollinations', 'fireworks', 'cometapi', 'google_ai_studio', 'vertexai', 'azure_openai', 'openai_compatible'],
    mode: 'chat',
    help: text`Less effort is faster and uses fewer tokens. Automatic leaves it to the model. Off stops reasoning where the model allows it.`,
    default: 'auto',
});
export const CHAT_VERBOSITY = setting('chat/verbosity', {
    label: text`Reply detail`,
    control: choice([
        option('auto', text`Automatic`),
        option('low', text`Low`),
        option('medium', text`Medium`),
        option('high', text`High`),
    ]),
    tags: ['response', 'request'],
    backends: ['openai', 'claude', 'openrouter', 'openai_compatible'],
    mode: 'chat',
    default: 'auto',
});
export const CHAT_ASSISTANT_IMPERSONATION = setting('chat/assistant_impersonation', {
    label: text`Start your impersonated message with`,
    control: prompt(),
    tags: ['prompts', 'prompt-list'],
    backends: ['claude'],
    mode: 'chat',
    default: '',
});
export const TEXT_N = setting('text/n', {
    label: text`Replies per request`,
    control: number(1),
    tags: ['response', 'request'],
    backends: ['mancer', 'infermaticai', 'vllm', 'aphrodite', 'tabby', 'llamacpp'],
    mode: 'text',
    help: text`Each extra reply becomes a swipe.`,
    default: 1,
});
export const TEXT_TEMP = setting('text/temp', {
    label: text`Temperature`,
    control: range(0, 5, 0.01),
    tags: ['response', 'sampling'],
    mode: 'text',
    help: text`Higher is more random. 1 keeps the model’s own odds.`,
    default: 0.7,
});
export const TEXT_TOP_K = setting('text/top_k', {
    label: text`Top K`,
    control: range(-1, 500, 1),
    tags: ['response', 'sampling'],
    backends: ['openrouter', 'mancer', 'togetherai', 'infermaticai', 'ollama', 'vllm', 'aphrodite', 'dreamgen', 'tabby', 'llamacpp', 'text_generation_webui', 'featherless', 'huggingface', 'koboldcpp'],
    mode: 'text',
    help: text`Picks only from this many likeliest tokens. 0, or -1 on some servers, turns it off.`,
    default: 40,
});
export const TEXT_TOP_P = setting('text/top_p', {
    label: text`Top P`,
    control: range(0, 1, 0.01),
    tags: ['response', 'sampling'],
    mode: 'text',
    help: text`Picks only from the likeliest tokens that add up to this share. 1 turns it off.`,
    default: 0.5,
});
export const TEXT_TYPICAL_P = setting('text/typical_p', {
    label: text`Typical P`,
    control: range(0, 1, 0.01),
    tags: ['response', 'sampling'],
    backends: ['openrouter', 'mancer', 'togetherai', 'infermaticai', 'ollama', 'vllm', 'aphrodite', 'dreamgen', 'tabby', 'llamacpp', 'text_generation_webui', 'featherless', 'huggingface', 'koboldcpp'],
    mode: 'text',
    help: text`Prefers tokens about as surprising as usual. 1 turns it off.`,
    default: 1,
});
export const TEXT_MIN_P = setting('text/min_p', {
    label: text`Min P`,
    control: range(0, 1, 0.001),
    tags: ['response', 'sampling'],
    backends: ['openrouter', 'mancer', 'togetherai', 'infermaticai', 'ollama', 'vllm', 'aphrodite', 'dreamgen', 'tabby', 'llamacpp', 'text_generation_webui', 'featherless', 'huggingface', 'koboldcpp'],
    mode: 'text',
    help: text`Leaves out tokens less likely than this share of the likeliest. 0 turns it off.`,
    default: 0,
});
export const TEXT_TOP_A = setting('text/top_a', {
    label: text`Top A`,
    control: range(0, 1, 0.01),
    tags: ['response', 'sampling'],
    backends: ['openrouter', 'mancer', 'togetherai', 'infermaticai', 'ollama', 'vllm', 'aphrodite', 'dreamgen', 'tabby', 'text_generation_webui', 'featherless', 'huggingface', 'koboldcpp'],
    mode: 'text',
    help: text`Leaves out tokens below this times the square of the likeliest. 0 turns it off.`,
    default: 0,
});
export const TEXT_TFS = setting('text/tfs', {
    label: text`Tail-free sampling`,
    control: range(0, 1, 0.001),
    tags: ['response', 'sampling'],
    backends: ['openrouter', 'mancer', 'togetherai', 'infermaticai', 'ollama', 'vllm', 'aphrodite', 'dreamgen', 'tabby', 'text_generation_webui', 'featherless', 'huggingface', 'koboldcpp'],
    mode: 'text',
    help: text`Cuts off the long tail of unlikely tokens. 1 turns it off.`,
    default: 1,
});
export const TEXT_EPSILON_CUTOFF = setting('text/epsilon_cutoff', {
    label: text`Epsilon cutoff`,
    control: range(0, 9, 0.01),
    tags: ['response', 'sampling'],
    backends: ['mancer', 'aphrodite', 'text_generation_webui'],
    mode: 'text',
    help: text`Leaves out tokens below this odds floor, in ten-thousandths. 3 is reasonable, 0 turns it off.`,
    default: 0,
});
export const TEXT_NSIGMA = setting('text/nsigma', {
    label: text`Top N sigma`,
    control: range(0, 5, 0.01),
    tags: ['response', 'sampling'],
    backends: ['aphrodite', 'llamacpp', 'text_generation_webui', 'koboldcpp'],
    mode: 'text',
    help: text`Keeps tokens within this many standard deviations of the likeliest. 0 turns it off.`,
    default: 0,
});
export const TEXT_MIN_KEEP = setting('text/min_keep', {
    label: text`Keep at least`,
    control: range(0, 50, 1),
    tags: ['response', 'sampling'],
    backends: ['llamacpp'],
    mode: 'text',
    unit: text`tokens`,
    help: text`Other samplers leave at least this many tokens. 0 turns it off.`,
    default: 0,
});
export const TEXT_ETA_CUTOFF = setting('text/eta_cutoff', {
    label: text`Eta cutoff`,
    control: range(0, 20, 0.01),
    tags: ['response', 'sampling'],
    backends: ['mancer', 'aphrodite', 'text_generation_webui'],
    mode: 'text',
    help: text`In ten-thousandths. 3 is reasonable, 0 turns it off.`,
    default: 0,
});
export const TEXT_REP_PEN = setting('text/rep_pen', {
    label: text`Repetition penalty`,
    control: range(1, 3, 0.01),
    tags: ['response', 'sampling'],
    backends: ['openrouter', 'mancer', 'togetherai', 'infermaticai', 'ollama', 'vllm', 'aphrodite', 'dreamgen', 'tabby', 'llamacpp', 'text_generation_webui', 'featherless', 'huggingface', 'koboldcpp'],
    mode: 'text',
    help: text`Discourages repeating tokens. 1 turns it off.`,
    default: 1.2,
});
export const TEXT_REP_PEN_RANGE = setting('text/rep_pen_range', {
    label: text`Repetition penalty range`,
    control: range(-1, 8192, 1, 'context'),
    tags: ['response', 'sampling'],
    backends: ['ollama', 'tabby', 'llamacpp', 'text_generation_webui', 'koboldcpp'],
    mode: 'text',
    unit: text`tokens`,
    help: text`How far back to look. 0 for none, -1 for the whole context.`,
    default: 0,
});
export const TEXT_REP_PEN_SLOPE = setting('text/rep_pen_slope', {
    label: text`Repetition penalty slope`,
    control: range(0, 10, 0.01),
    tags: ['response', 'sampling'],
    backends: ['koboldcpp'],
    mode: 'text',
    help: text`Penalizes recent tokens more than old ones.`,
    default: 1,
});
export const TEXT_REP_PEN_DECAY = setting('text/rep_pen_decay', {
    label: text`Repetition penalty decay`,
    control: range(-1, 8192, 1, 'context'),
    tags: ['response', 'sampling'],
    backends: ['tabby'],
    mode: 'text',
    unit: text`tokens`,
    default: 0,
});
export const TEXT_ENCODER_REP_PEN = setting('text/encoder_rep_pen', {
    label: text`Encoder repetition penalty`,
    control: range(0.8, 1.5, 0.01),
    tags: ['response', 'sampling'],
    backends: ['text_generation_webui'],
    mode: 'text',
    help: text`Above 1 sticks to the prompt, below 1 strays from it.`,
    default: 1,
});
export const TEXT_FREQ_PEN = setting('text/freq_pen', {
    label: text`Frequency penalty`,
    control: range(-2, 2, 0.01),
    tags: ['response', 'sampling'],
    mode: 'text',
    help: text`Discourages tokens the more often they were used.`,
    default: 0,
});
export const TEXT_PRESENCE_PEN = setting('text/presence_pen', {
    label: text`Presence penalty`,
    control: range(-2, 2, 0.01),
    tags: ['response', 'sampling'],
    mode: 'text',
    help: text`Discourages tokens that were used at all.`,
    default: 0,
});
export const TEXT_NO_REPEAT_NGRAM_SIZE = setting('text/no_repeat_ngram_size', {
    label: text`Never repeat phrases of`,
    control: range(0, 20, 1),
    tags: ['response', 'sampling'],
    backends: ['aphrodite', 'text_generation_webui'],
    mode: 'text',
    unit: text`tokens`,
    help: text`0 turns it off.`,
    default: 0,
});
export const TEXT_SKEW = setting('text/skew', {
    label: text`Skew`,
    control: range(-5, 5, 0.01),
    tags: ['response', 'sampling'],
    backends: ['aphrodite', 'tabby'],
    mode: 'text',
    default: 0,
});
export const TEXT_MIN_LENGTH = setting('text/min_length', {
    label: text`Minimum response length`,
    control: range(0, 2000, 1),
    tags: ['response', 'sampling'],
    backends: ['mancer', 'infermaticai', 'aphrodite', 'dreamgen', 'tabby', 'text_generation_webui'],
    mode: 'text',
    unit: text`tokens`,
    default: 0,
});
export const TEXT_MAX_TOKENS_SECOND = setting('text/max_tokens_second', {
    label: text`Speed limit`,
    control: range(0, 20, 1),
    tags: ['response', 'request'],
    backends: ['text_generation_webui'],
    mode: 'text',
    unit: text`tokens per second`,
    help: text`0 for no limit.`,
    default: 0,
});
export const TEXT_ADAPTIVE_TARGET = setting('text/adaptive_target', {
    label: text`Target`,
    control: range(-0.01, 1, 0.01),
    tags: ['response', 'sampling', 'adaptive-p'],
    backends: ['tabby', 'llamacpp', 'text_generation_webui', 'koboldcpp'],
    mode: 'text',
    help: text`Below 0 turns it off.`,
    default: -0.01,
});
export const TEXT_ADAPTIVE_DECAY = setting('text/adaptive_decay', {
    label: text`Decay`,
    control: range(0, 0.99, 0.01),
    tags: ['response', 'sampling', 'adaptive-p'],
    backends: ['tabby', 'llamacpp', 'text_generation_webui', 'koboldcpp'],
    mode: 'text',
    default: 0.9,
});
export const TEXT_SMOOTHING_FACTOR = setting('text/smoothing_factor', {
    label: text`Smoothing factor`,
    control: range(0, 10, 0.01),
    tags: ['response', 'sampling', 'smoothing'],
    backends: ['mancer', 'aphrodite', 'tabby', 'text_generation_webui', 'koboldcpp'],
    mode: 'text',
    help: text`Lower is more creative. 0.2 to 0.3 suits most models. 0 turns it off.`,
    default: 0,
});
export const TEXT_SMOOTHING_CURVE = setting('text/smoothing_curve', {
    label: text`Smoothing curve`,
    control: range(1, 10, 0.01),
    tags: ['response', 'sampling', 'smoothing'],
    backends: ['mancer', 'aphrodite', 'text_generation_webui', 'koboldcpp'],
    mode: 'text',
    help: text`Higher punishes unlikely tokens more. 1 uses the factor alone.`,
    default: 1,
});
export const TEXT_XTC_THRESHOLD = setting('text/xtc_threshold', {
    label: text`Threshold`,
    control: range(0, 0.5, 0.01),
    tags: ['response', 'sampling', 'xtc'],
    backends: ['mancer', 'aphrodite', 'tabby', 'llamacpp', 'text_generation_webui', 'koboldcpp'],
    mode: 'text',
    help: text`Tokens at least this likely may be left out.`,
    default: 0.1,
});
export const TEXT_XTC_PROBABILITY = setting('text/xtc_probability', {
    label: text`Chance`,
    control: range(0, 1, 0.01),
    tags: ['response', 'sampling', 'xtc'],
    backends: ['mancer', 'aphrodite', 'tabby', 'llamacpp', 'text_generation_webui', 'koboldcpp'],
    mode: 'text',
    help: text`How often the likeliest tokens are left out. 0 turns it off.`,
    default: 0,
});
export const TEXT_DRY_MULTIPLIER = setting('text/dry_multiplier', {
    label: text`Multiplier`,
    control: range(0, 5, 0.01),
    tags: ['response', 'sampling', 'dry'],
    backends: ['mancer', 'aphrodite', 'dreamgen', 'tabby', 'llamacpp', 'text_generation_webui', 'koboldcpp'],
    mode: 'text',
    help: text`Discourages tokens that would repeat an earlier sequence. 0 turns it off.`,
    default: 0,
});
export const TEXT_DRY_BASE = setting('text/dry_base', {
    label: text`Base`,
    control: range(1, 4, 0.01),
    tags: ['response', 'sampling', 'dry'],
    backends: ['mancer', 'aphrodite', 'dreamgen', 'tabby', 'llamacpp', 'text_generation_webui', 'koboldcpp'],
    mode: 'text',
    help: text`How fast the penalty grows with the sequence length.`,
    default: 1.75,
});
export const TEXT_DRY_ALLOWED_LENGTH = setting('text/dry_allowed_length', {
    label: text`Allowed length`,
    control: range(1, 20, 1),
    tags: ['response', 'sampling', 'dry'],
    backends: ['mancer', 'aphrodite', 'dreamgen', 'tabby', 'llamacpp', 'text_generation_webui', 'koboldcpp'],
    mode: 'text',
    unit: text`tokens`,
    help: text`Sequences this long repeat freely.`,
    default: 2,
});
export const TEXT_DRY_PENALTY_LAST_N = setting('text/dry_penalty_last_n', {
    label: text`Penalty range`,
    control: range(0, 8192, 1, 'context'),
    tags: ['response', 'sampling', 'dry'],
    backends: ['aphrodite', 'tabby', 'llamacpp', 'koboldcpp'],
    mode: 'text',
    unit: text`tokens`,
    help: text`How far back to look. 0 for the whole context.`,
    default: 0,
});
export const TEXT_DRY_SEQUENCE_BREAKERS = setting('text/dry_sequence_breakers', {
    label: text`Sequence breakers`,
    control: line(),
    tags: ['response', 'sampling', 'dry'],
    backends: ['mancer', 'aphrodite', 'dreamgen', 'tabby', 'llamacpp', 'text_generation_webui', 'koboldcpp'],
    mode: 'text',
    help: text`Quoted texts in square brackets, like ["\\n", ":"]. A breaker ends a sequence.`,
    default: '["\\n", ":", "\\"", "*"]',
});
export const TEXT_DYNATEMP = setting('text/dynatemp', {
    label: text`Dynamic temperature`,
    control: toggle(),
    tags: ['response', 'sampling', 'dynamic-temperature'],
    backends: ['mancer', 'aphrodite', 'tabby', 'llamacpp', 'text_generation_webui', 'koboldcpp'],
    mode: 'text',
    help: text`Changes the temperature for each token by how sure the model is.`,
    default: false,
});
export const TEXT_MIN_TEMP = setting('text/min_temp', {
    label: text`Lowest temperature`,
    control: range(0, 5, 0.01),
    tags: ['response', 'sampling', 'dynamic-temperature'],
    backends: ['mancer', 'aphrodite', 'tabby', 'llamacpp', 'text_generation_webui', 'koboldcpp'],
    mode: 'text',
    default: 0,
});
export const TEXT_MAX_TEMP = setting('text/max_temp', {
    label: text`Highest temperature`,
    control: range(0, 5, 0.01),
    tags: ['response', 'sampling', 'dynamic-temperature'],
    backends: ['mancer', 'aphrodite', 'tabby', 'llamacpp', 'text_generation_webui', 'koboldcpp'],
    mode: 'text',
    default: 2,
});
export const TEXT_DYNATEMP_EXPONENT = setting('text/dynatemp_exponent', {
    label: text`Exponent`,
    control: range(0.001, 10, 0.001),
    tags: ['response', 'sampling', 'dynamic-temperature'],
    backends: ['mancer', 'aphrodite', 'tabby', 'llamacpp', 'text_generation_webui', 'koboldcpp'],
    mode: 'text',
    default: 1,
});
export const TEXT_MIROSTAT_MODE = setting('text/mirostat_mode', {
    label: text`Mode`,
    control: range(0, 2, 1),
    tags: ['response', 'sampling', 'mirostat'],
    backends: ['infermaticai', 'tabby', 'llamacpp', 'text_generation_webui', 'koboldcpp'],
    mode: 'text',
    help: text`Keeps the text about as surprising as the prompt. 0 is off, 1 is Mirostat 1 (llama.cpp only), 2 is Mirostat 2.`,
    default: 0,
});
export const TEXT_MIROSTAT_TAU = setting('text/mirostat_tau', {
    label: text`Tau`,
    control: range(0, 20, 0.01),
    tags: ['response', 'sampling', 'mirostat'],
    backends: ['infermaticai', 'tabby', 'llamacpp', 'text_generation_webui', 'koboldcpp'],
    mode: 'text',
    help: text`How varied the text may be.`,
    default: 5,
});
export const TEXT_MIROSTAT_ETA = setting('text/mirostat_eta', {
    label: text`Eta`,
    control: range(0, 1, 0.01),
    tags: ['response', 'sampling', 'mirostat'],
    backends: ['infermaticai', 'tabby', 'llamacpp', 'text_generation_webui', 'koboldcpp'],
    mode: 'text',
    help: text`How fast it adapts.`,
    default: 0.1,
});
export const TEXT_GRAMMAR_STRING = setting('text/grammar_string', {
    label: text`Grammar`,
    control: code('grammar'),
    tags: ['response', 'constraints'],
    backends: ['aphrodite', 'tabby', 'text_generation_webui'],
    mode: 'text',
    help: text`A GBNF or EBNF grammar the reply must follow, as the server accepts.`,
    default: '',
});
export const TEXT_JSON_SCHEMA = setting('text/json_schema', {
    label: text`Reply shape`,
    control: code('json'),
    tags: ['response', 'constraints'],
    backends: ['aphrodite', 'tabby', 'llamacpp'],
    mode: 'text',
    help: text`A JSON schema the reply must follow.`,
    default: null,
});
export const TEXT_JSON_SCHEMA_ALLOW_EMPTY = setting('text/json_schema_allow_empty', {
    label: text`Allow an empty schema`,
    control: toggle(),
    tags: ['response', 'constraints'],
    mode: 'text',
    default: false,
});
export const TEXT_NUM_BEAMS = setting('text/num_beams', {
    label: text`Beams`,
    control: range(1, 20, 1),
    tags: ['response', 'sampling', 'beam-search'],
    backends: ['text_generation_webui'],
    mode: 'text',
    help: text`How many candidate replies are kept at each step.`,
    default: 1,
});
export const TEXT_LENGTH_PENALTY = setting('text/length_penalty', {
    label: text`Length penalty`,
    control: range(-5, 5, 0.1),
    tags: ['response', 'sampling', 'beam-search'],
    backends: ['text_generation_webui'],
    mode: 'text',
    help: text`Above 0 favors longer candidates, below 0 shorter ones.`,
    default: 1,
});
export const TEXT_EARLY_STOPPING = setting('text/early_stopping', {
    label: text`Stop early`,
    control: toggle(),
    tags: ['response', 'sampling', 'beam-search'],
    backends: ['text_generation_webui'],
    mode: 'text',
    help: text`Stops as soon as there are as many candidates as beams.`,
    default: false,
});
export const TEXT_PENALTY_ALPHA = setting('text/penalty_alpha', {
    label: text`Penalty alpha`,
    control: range(0, 5, 0.05),
    tags: ['response', 'sampling', 'contrastive-search'],
    backends: ['text_generation_webui'],
    mode: 'text',
    help: text`0 turns it off.`,
    default: 0,
});
export const TEXT_DO_SAMPLE = setting('text/do_sample', {
    label: text`Sample`,
    control: toggle(),
    tags: ['response', 'sampling'],
    backends: ['text_generation_webui'],
    mode: 'text',
    help: text`Off always picks the likeliest token.`,
    default: true,
});
export const TEXT_ADD_BOS_TOKEN = setting('text/add_bos_token', {
    label: text`Add a start token`,
    control: toggle(),
    tags: ['response', 'request'],
    backends: ['tabby', 'text_generation_webui'],
    mode: 'text',
    help: text`Off can make replies more creative.`,
    default: true,
});
export const TEXT_BAN_EOS_TOKEN = setting('text/ban_eos_token', {
    label: text`Ban the end token`,
    control: toggle(),
    tags: ['response', 'request'],
    backends: ['dreamgen', 'tabby', 'llamacpp', 'text_generation_webui', 'koboldcpp'],
    mode: 'text',
    help: text`The model can’t end the reply early.`,
    default: false,
});
export const TEXT_IGNORE_EOS_TOKEN = setting('text/ignore_eos_token', {
    label: text`Ignore the end token`,
    control: toggle(),
    tags: ['response', 'request'],
    backends: ['infermaticai', 'vllm', 'aphrodite'],
    mode: 'text',
    default: false,
});
export const TEXT_SKIP_SPECIAL_TOKENS = setting('text/skip_special_tokens', {
    label: text`Leave out special tokens`,
    control: toggle(),
    tags: ['response', 'request'],
    backends: ['openrouter', 'mancer', 'togetherai', 'infermaticai', 'ollama', 'vllm', 'aphrodite', 'dreamgen', 'tabby', 'llamacpp', 'text_generation_webui', 'featherless', 'huggingface', 'koboldcpp'],
    mode: 'text',
    default: true,
});
export const TEXT_INCLUDE_REASONING = setting('text/include_reasoning', {
    label: text`Ask for reasoning`,
    control: toggle(),
    tags: ['response', 'reasoning'],
    backends: ['openrouter'],
    mode: 'text',
    default: true,
});
export const TEXT_TEMPERATURE_LAST = setting('text/temperature_last', {
    label: text`Apply temperature last`,
    control: toggle(),
    tags: ['response', 'sampling'],
    backends: ['aphrodite', 'tabby', 'text_generation_webui'],
    mode: 'text',
    help: text`Picks the likely tokens first, then applies temperature. Off can make replies incoherent.`,
    default: true,
});
export const TEXT_SPECULATIVE_NGRAM = setting('text/speculative_ngram', {
    label: text`Speculative decoding without a draft model`,
    control: toggle(),
    tags: ['response', 'request'],
    backends: ['tabby'],
    mode: 'text',
    help: text`A draft model works better when you have one.`,
    default: false,
});
export const TEXT_SPACES_BETWEEN_SPECIAL_TOKENS = setting('text/spaces_between_special_tokens', {
    label: text`Spaces between special tokens`,
    control: toggle(),
    tags: ['response', 'request'],
    backends: ['infermaticai', 'vllm', 'aphrodite'],
    mode: 'text',
    default: true,
});
export const TEXT_SEED = setting('text/seed', {
    label: text`Seed`,
    control: number(-1),
    tags: ['response', 'request'],
    backends: ['mancer', 'infermaticai', 'ollama', 'vllm', 'aphrodite', 'llamacpp', 'text_generation_webui', 'huggingface', 'openai_compatible', 'koboldcpp'],
    mode: 'text',
    help: text`The same seed gives the same reply. -1 picks one at random.`,
    default: -1,
});
export const TEXT_SEND_BANNED_TOKENS = setting('text/send_banned_tokens', {
    label: text`Send banned tokens`,
    control: toggle(),
    tags: ['response', 'constraints'],
    backends: ['openrouter', 'mancer', 'togetherai', 'infermaticai', 'ollama', 'vllm', 'aphrodite', 'dreamgen', 'tabby', 'llamacpp', 'text_generation_webui', 'featherless', 'huggingface', 'koboldcpp'],
    mode: 'text',
    default: true,
});
export const TEXT_GLOBAL_BANNED_TOKENS = setting('text/global_banned_tokens', {
    label: text`Banned tokens, all presets`,
    control: code('tokens'),
    tags: ['response', 'constraints'],
    backends: ['openrouter', 'mancer', 'togetherai', 'infermaticai', 'ollama', 'vllm', 'aphrodite', 'dreamgen', 'tabby', 'llamacpp', 'text_generation_webui', 'featherless', 'huggingface', 'koboldcpp'],
    mode: 'text',
    help: text`One per line: text, token numbers in square brackets, or a quoted string.`,
    default: '',
});
export const TEXT_BANNED_TOKENS = setting('text/banned_tokens', {
    label: text`Banned tokens, this preset`,
    control: code('tokens'),
    tags: ['response', 'constraints'],
    backends: ['openrouter', 'mancer', 'togetherai', 'infermaticai', 'ollama', 'vllm', 'aphrodite', 'dreamgen', 'tabby', 'llamacpp', 'text_generation_webui', 'featherless', 'huggingface', 'koboldcpp'],
    mode: 'text',
    help: text`One per line: text, token numbers in square brackets, or a quoted string.`,
    default: '',
});
export const TEXT_GUIDANCE_SCALE = setting('text/guidance_scale', {
    label: text`Guidance scale`,
    control: range(0.1, 4, 0.05),
    tags: ['response', 'guidance'],
    backends: ['tabby', 'text_generation_webui'],
    mode: 'text',
    help: text`1 turns it off.`,
    default: 1,
});
export const TEXT_NEGATIVE_PROMPT = setting('text/negative_prompt', {
    label: text`Negative prompt`,
    control: prompt(),
    tags: ['response', 'guidance'],
    backends: ['tabby', 'text_generation_webui'],
    mode: 'text',
    help: text`Text describing what you don’t want in the reply.`,
    default: '',
});
export const WORLD_INFO_DEPTH = setting('world_info/depth', {
    label: text`Scan depth`,
    control: number(0, 1000),
    tags: ['lorebooks', 'lorebook-scan'],
    unit: text`messages`,
    help: text`How many of the newest messages are scanned for keys.`,
    default: 2,
});
export const WORLD_INFO_INCLUDE_NAMES = setting('world_info/include_names', {
    label: text`Include names`,
    control: toggle(),
    tags: ['lorebooks', 'lorebook-scan'],
    help: text`Each message is scanned with its sender’s name in front.`,
    default: true,
});
export const WORLD_INFO_CASE_SENSITIVE = setting('world_info/case_sensitive', {
    label: text`Match case`,
    control: toggle(),
    tags: ['lorebooks', 'lorebook-scan'],
    help: text`“Rose” won’t match “rose”.`,
    default: false,
});
export const WORLD_INFO_MATCH_WHOLE_WORDS = setting('world_info/match_whole_words', {
    label: text`Match whole words`,
    control: toggle(),
    tags: ['lorebooks', 'lorebook-scan'],
    help: text`“cat” won’t match “category”.`,
    default: false,
});
export const WORLD_INFO_USE_GROUP_SCORING = setting('world_info/use_group_scoring', {
    label: text`Score groups`,
    control: toggle(),
    tags: ['lorebooks', 'lorebook-scan'],
    help: text`In an inclusion group, only the entries with the most key matches can be picked.`,
    default: false,
});
export const WORLD_INFO_BUDGET = setting('world_info/budget', {
    label: text`Budget`,
    control: number(1, 100),
    tags: ['lorebooks', 'lorebook-budget'],
    unit: text`% of context`,
    help: text`Entries past this share of the context are left out.`,
    default: 25,
});
export const WORLD_INFO_BUDGET_CAP = setting('world_info/budget_cap', {
    label: text`Budget cap`,
    control: number(0, 65536),
    tags: ['lorebooks', 'lorebook-budget'],
    unit: text`tokens`,
    help: text`A limit on top of the share. 0 for none.`,
    default: 0,
});
export const WORLD_INFO_CHARACTER_STRATEGY = setting('world_info/character_strategy', {
    label: text`Insertion order`,
    control: choice([
        option('evenly', text`Sorted evenly`),
        option('character_first', text`Character lore first`),
        option('global_first', text`Global lore first`),
    ]),
    tags: ['lorebooks', 'lorebook-budget'],
    help: text`Chat and persona lorebooks always come first.`,
    default: 'character_first',
});
export const WORLD_INFO_OVERFLOW_ALERT = setting('world_info/overflow_alert', {
    label: text`Alert on overflow`,
    control: toggle(),
    tags: ['lorebooks', 'lorebook-budget'],
    help: text`Shows a notice when entries were left out of the budget.`,
    default: false,
});
export const WORLD_INFO_RECURSIVE = setting('world_info/recursive', {
    label: text`Recursive scan`,
    control: toggle(),
    tags: ['lorebooks', 'lorebook-recursion'],
    help: text`The text of active entries is scanned for more keys.`,
    default: false,
});
export const WORLD_INFO_MAX_RECURSION_STEPS = setting('world_info/max_recursion_steps', {
    label: text`Recursion steps`,
    control: number(0, 10),
    tags: ['lorebooks', 'lorebook-recursion'],
    help: text`0 for no limit, 1 for none, 2 for one round, and so on. Turns off minimum activations.`,
    default: 0,
    excludes: 'world_info/min_activations',
});
export const WORLD_INFO_MIN_ACTIVATIONS = setting('world_info/min_activations', {
    label: text`Minimum activations`,
    control: number(0, 100),
    tags: ['lorebooks', 'lorebook-recursion'],
    help: text`Scans older messages until this many entries activate or the budget is full. 0 turns it off. Turns off recursion.`,
    default: 0,
    excludes: 'world_info/max_recursion_steps',
});
export const WORLD_INFO_MIN_ACTIVATIONS_DEPTH_MAX = setting('world_info/min_activations_depth_max', {
    label: text`Deepest scan for minimum activations`,
    control: number(0, 100),
    tags: ['lorebooks', 'lorebook-recursion'],
    unit: text`messages`,
    help: text`0 for the whole chat.`,
    default: 0,
});
// Entries `{ id, text, value }`: `text` is plain text or a JSON array of token ids, `value` its bias. A logit bias
// preset is a preset containing only this setting; enable it to apply.
export const CHAT_LOGIT_BIAS = setting('chat/logit_bias', {
    label: text`Token bias`,
    control: editor('logit-bias'),
    tags: ['response', 'logit-bias'],
    mode: 'chat',
    help: text`Makes chosen words more or less likely.`,
    default: [],
});
export const CHAT_PROMPTS = setting('chat/prompts', {
    label: text`Prompts`,
    control: editor('prompts'),
    tags: ['prompts', 'prompt-list'],
    mode: 'chat',
    default: [
        // Content comes from sysprompt/content and sysprompt/post_history (shared with text completion); these
        // markers only set their position.
        { name: 'System Prompt', system_prompt: true, role: 'system', identifier: 'system_prompt', marker: true },
        { name: 'Auxiliary Prompt', system_prompt: true, role: 'system', content: '', identifier: 'auxiliary_prompt' },
        { identifier: 'chat_examples', name: 'Chat Examples', system_prompt: true, marker: true },
        {
            name: 'Post-History Instructions',
            system_prompt: true,
            role: 'system',
            identifier: 'post_history_instructions',
            marker: true,
        },
        { identifier: 'chat_history', name: 'Chat History', system_prompt: true, marker: true },
        { identifier: 'world_info_after', name: 'World Info (after)', system_prompt: true, marker: true },
        { identifier: 'world_info_before', name: 'World Info (before)', system_prompt: true, marker: true },
        {
            identifier: 'enhance_definitions',
            role: 'system',
            name: 'Enhance Definitions',
            content:
                'If you have more knowledge of {{char}}, add to the character\'s lore and personality to enhance them but keep the Character Sheet\'s definitions absolute.',
            system_prompt: true,
            marker: false,
        },
        { identifier: 'char_description', name: 'Char Description', system_prompt: true, marker: true },
        { identifier: 'char_personality', name: 'Char Personality', system_prompt: true, marker: true },
        { identifier: 'scenario', name: 'Scenario', system_prompt: true, marker: true },
        { identifier: 'persona_description', name: 'Persona Description', system_prompt: true, marker: true },
    ],
});
export const CHAT_PROMPT_ORDER = setting('chat/prompt_order', {
    label: text`Prompt order`,
    control: editor('prompt-order'),
    tags: ['prompts', 'prompt-list'],
    mode: 'chat',
    default: [],
});
export const TEXT_SAMPLER_ORDER = setting('text/sampler_order', {
    label: text`Sampler order`,
    control: editor('sampler-order'),
    tags: ['response', 'sampler-order'],
    mode: 'text',
    default: [6, 0, 1, 3, 4, 2, 5],
});
export const TEXT_SAMPLER_PRIORITY = setting('text/sampler_priority', {
    label: text`Sampler priority`,
    control: editor('sampler-order'),
    tags: ['response', 'sampler-order'],
    mode: 'text',
    default: [
        'repetition_penalty',
        'presence_penalty',
        'frequency_penalty',
        'dry',
        'temperature',
        'dynamic_temperature',
        'quadratic_sampling',
        'top_n_sigma',
        'top_k',
        'top_p',
        'typical_p',
        'epsilon_cutoff',
        'eta_cutoff',
        'tfs',
        'top_a',
        'min_p',
        'adaptive_p',
        'mirostat',
        'xtc',
        'encoder_repetition_penalty',
        'no_repeat_ngram',
    ],
});
export const TEXT_SAMPLERS = setting('text/samplers', {
    label: text`Samplers`,
    control: editor('sampler-order'),
    tags: ['response', 'sampler-order'],
    mode: 'text',
    help: text`Which samplers run, in order.`,
    default: [
        'penalties',
        'dry',
        'top_n_sigma',
        'top_k',
        'typ_p',
        'top_p',
        'min_p',
        'xtc',
        'temperature',
        'adaptive_p',
    ],
});
export const TEXT_SAMPLERS_PRIORITIES = setting('text/samplers_priorities', {
    label: text`Sampler priorities`,
    control: editor('sampler-order'),
    tags: ['response', 'sampler-order'],
    mode: 'text',
    default: [
        'dry',
        'penalties',
        'no_repeat_ngram',
        'temperature',
        'top_nsigma',
        'top_p_top_k',
        'top_a',
        'min_p',
        'tfs',
        'eta_cutoff',
        'epsilon_cutoff',
        'typical_p',
        'quadratic',
        'xtc',
    ],
});
export const TEXT_LOGIT_BIAS = setting('text/logit_bias', {
    label: text`Token bias`,
    control: editor('logit-bias'),
    tags: ['response', 'logit-bias'],
    mode: 'text',
    help: text`Makes chosen words more or less likely.`,
    default: [],
});
export const NOVEL_TEMPERATURE = setting('novel/temperature', {
    label: text`Temperature`,
    control: range(0.1, 2.5, 0.01),
    tags: ['response', 'sampling'],
    backends: ['novel'],
    mode: 'text',
    help: text`Higher is more random.`,
    default: 1.5,
});
export const NOVEL_REPETITION_PENALTY = setting('novel/repetition_penalty', {
    label: text`Repetition penalty`,
    control: range(1, 8, 0.025),
    tags: ['response', 'sampling'],
    backends: ['novel'],
    mode: 'text',
    help: text`Discourages repeating tokens. 1 turns it off.`,
    default: 2.25,
});
export const NOVEL_REPETITION_PENALTY_RANGE = setting('novel/repetition_penalty_range', {
    label: text`Repetition penalty range`,
    control: range(0, 8192, 1, 'context'),
    tags: ['response', 'sampling'],
    backends: ['novel'],
    mode: 'text',
    unit: text`tokens`,
    default: 2048,
});
export const NOVEL_REPETITION_PENALTY_SLOPE = setting('novel/repetition_penalty_slope', {
    label: text`Repetition penalty slope`,
    control: range(0, 10, 0.01),
    tags: ['response', 'sampling'],
    backends: ['novel'],
    mode: 'text',
    default: 0.09,
});
export const NOVEL_REPETITION_PENALTY_FREQUENCY = setting('novel/repetition_penalty_frequency', {
    label: text`Frequency penalty`,
    control: range(0, 1, 0.001),
    tags: ['response', 'sampling'],
    backends: ['novel'],
    mode: 'text',
    default: 0,
});
export const NOVEL_REPETITION_PENALTY_PRESENCE = setting('novel/repetition_penalty_presence', {
    label: text`Presence penalty`,
    control: range(0, 1, 0.001),
    tags: ['response', 'sampling'],
    backends: ['novel'],
    mode: 'text',
    default: 0.005,
});
export const NOVEL_TAIL_FREE_SAMPLING = setting('novel/tail_free_sampling', {
    label: text`Tail-free sampling`,
    control: range(0, 1, 0.001),
    tags: ['response', 'sampling'],
    backends: ['novel'],
    mode: 'text',
    help: text`1 turns it off.`,
    default: 0.975,
});
export const NOVEL_TOP_K = setting('novel/top_k', {
    label: text`Top K`,
    control: range(0, 300, 1),
    tags: ['response', 'sampling'],
    backends: ['novel'],
    mode: 'text',
    help: text`0 turns it off.`,
    default: 10,
});
export const NOVEL_TOP_P = setting('novel/top_p', {
    label: text`Top P`,
    control: range(0, 1, 0.001),
    tags: ['response', 'sampling'],
    backends: ['novel'],
    mode: 'text',
    help: text`1 turns it off.`,
    default: 0.75,
});
export const NOVEL_TOP_A = setting('novel/top_a', {
    label: text`Top A`,
    control: range(0, 1, 0.001),
    tags: ['response', 'sampling'],
    backends: ['novel'],
    mode: 'text',
    help: text`0 turns it off.`,
    default: 0.08,
});
export const NOVEL_TYPICAL_P = setting('novel/typical_p', {
    label: text`Typical P`,
    control: range(0, 1, 0.001),
    tags: ['response', 'sampling'],
    backends: ['novel'],
    mode: 'text',
    help: text`1 turns it off.`,
    default: 0.975,
});
export const NOVEL_MIN_P = setting('novel/min_p', {
    label: text`Min P`,
    control: range(0, 1, 0.001),
    tags: ['response', 'sampling'],
    backends: ['novel'],
    mode: 'text',
    help: text`0 turns it off.`,
    default: 0,
});
export const NOVEL_MATH1_TEMP = setting('novel/math1_temp', {
    label: text`Unified temperature`,
    control: range(0, 1.5, 0.01),
    tags: ['response', 'sampling'],
    backends: ['novel'],
    mode: 'text',
    default: 1,
});
export const NOVEL_MATH1_QUAD = setting('novel/math1_quad', {
    label: text`Unified quadratic`,
    control: range(0, 0.4, 0.01),
    tags: ['response', 'sampling'],
    backends: ['novel'],
    mode: 'text',
    default: 0,
});
export const NOVEL_MATH1_QUAD_ENTROPY_SCALE = setting('novel/math1_quad_entropy_scale', {
    label: text`Unified entropy scale`,
    control: range(-0.4, 0.4, 0.01),
    tags: ['response', 'sampling'],
    backends: ['novel'],
    mode: 'text',
    default: 0,
});
export const NOVEL_MIN_LENGTH = setting('novel/min_length', {
    label: text`Minimum response length`,
    control: range(1, 150, 1),
    tags: ['response', 'sampling'],
    backends: ['novel'],
    mode: 'text',
    unit: text`tokens`,
    default: 1,
});
export const NOVEL_MIROSTAT_LR = setting('novel/mirostat_lr', {
    label: text`Learning rate`,
    control: range(0, 1, 0.01),
    tags: ['response', 'sampling', 'mirostat'],
    backends: ['novel'],
    mode: 'text',
    default: 1,
});
export const NOVEL_MIROSTAT_TAU = setting('novel/mirostat_tau', {
    label: text`Tau`,
    control: range(0, 6, 0.01),
    tags: ['response', 'sampling', 'mirostat'],
    backends: ['novel'],
    mode: 'text',
    help: text`0 turns it off.`,
    default: 0,
});
export const NOVEL_PHRASE_REP_PEN = setting('novel/phrase_rep_pen', {
    label: text`Phrase repetition penalty`,
    control: choice([
        option('off', text`Off`),
        option('very_light', text`Very light`),
        option('light', text`Light`),
        option('medium', text`Medium`),
        option('aggressive', text`Aggressive`),
        option('very_aggressive', text`Very aggressive`),
    ]),
    tags: ['response', 'sampling'],
    backends: ['novel'],
    mode: 'text',
    default: 'off',
});
export const NOVEL_PREAMBLE = setting('novel/preamble', {
    label: text`Preamble`,
    control: prompt(),
    tags: ['prompts', 'system-prompt'],
    backends: ['novel'],
    mode: 'text',
    help: text`Sent before the context.`,
    default: '[ Style: chat, complex, sensory, visceral ]',
});
export const NOVEL_PREFIX = setting('novel/prefix', {
    label: text`Module`,
    control: line(),
    tags: ['response', 'request'],
    backends: ['novel'],
    mode: 'text',
    default: '',
});
export const NOVEL_BANNED_TOKENS = setting('novel/banned_tokens', {
    label: text`Banned tokens`,
    control: code('tokens'),
    tags: ['response', 'constraints'],
    backends: ['novel'],
    mode: 'text',
    help: text`One per line: text, token numbers in square brackets, or a quoted string.`,
    default: '',
});
export const NOVEL_ORDER = setting('novel/order', {
    label: text`Sampler order`,
    control: editor('sampler-order'),
    tags: ['response', 'sampler-order'],
    backends: ['novel'],
    mode: 'text',
    default: [1, 5, 0, 2, 3, 4],
});
export const NOVEL_LOGIT_BIAS = setting('novel/logit_bias', {
    label: text`Token bias`,
    control: editor('logit-bias'),
    tags: ['response', 'logit-bias'],
    backends: ['novel'],
    mode: 'text',
    help: text`Makes chosen words more or less likely.`,
    default: [],
});
export const KOBOLD_TEMP = setting('kobold/temp', {
    label: text`Temperature`,
    control: range(0, 5, 0.01),
    tags: ['response', 'sampling'],
    backends: ['kobold'],
    mode: 'text',
    help: text`Higher is more random.`,
    default: 1,
});
export const KOBOLD_REP_PEN = setting('kobold/rep_pen', {
    label: text`Repetition penalty`,
    control: range(1, 3, 0.01),
    tags: ['response', 'sampling'],
    backends: ['kobold'],
    mode: 'text',
    help: text`1 turns it off.`,
    default: 1,
});
export const KOBOLD_REP_PEN_RANGE = setting('kobold/rep_pen_range', {
    label: text`Repetition penalty range`,
    control: range(0, 8192, 1, 'context'),
    tags: ['response', 'sampling'],
    backends: ['kobold'],
    mode: 'text',
    unit: text`tokens`,
    default: 0,
});
export const KOBOLD_TOP_P = setting('kobold/top_p', {
    label: text`Top P`,
    control: range(0, 1, 0.01),
    tags: ['response', 'sampling'],
    backends: ['kobold'],
    mode: 'text',
    help: text`1 turns it off.`,
    default: 1,
});
export const KOBOLD_MIN_P = setting('kobold/min_p', {
    label: text`Min P`,
    control: range(0, 1, 0.001),
    tags: ['response', 'sampling'],
    backends: ['kobold'],
    mode: 'text',
    help: text`0 turns it off.`,
    default: 0,
});
export const KOBOLD_TOP_A = setting('kobold/top_a', {
    label: text`Top A`,
    control: range(0, 1, 0.01),
    tags: ['response', 'sampling'],
    backends: ['kobold'],
    mode: 'text',
    help: text`0 turns it off.`,
    default: 1,
});
export const KOBOLD_TOP_K = setting('kobold/top_k', {
    label: text`Top K`,
    control: range(0, 500, 1),
    tags: ['response', 'sampling'],
    backends: ['kobold'],
    mode: 'text',
    help: text`0 turns it off.`,
    default: 0,
});
export const KOBOLD_TYPICAL = setting('kobold/typical', {
    label: text`Typical P`,
    control: range(0, 1, 0.01),
    tags: ['response', 'sampling'],
    backends: ['kobold'],
    mode: 'text',
    help: text`1 turns it off.`,
    default: 1,
});
export const KOBOLD_TFS = setting('kobold/tfs', {
    label: text`Tail-free sampling`,
    control: range(0, 1, 0.001),
    tags: ['response', 'sampling'],
    backends: ['kobold'],
    mode: 'text',
    help: text`1 turns it off.`,
    default: 1,
});
export const KOBOLD_REP_PEN_SLOPE = setting('kobold/rep_pen_slope', {
    label: text`Repetition penalty slope`,
    control: range(0, 10, 0.01),
    tags: ['response', 'sampling'],
    backends: ['kobold'],
    mode: 'text',
    default: 0.9,
});
export const KOBOLD_SAMPLER_ORDER = setting('kobold/sampler_order', {
    label: text`Sampler order`,
    control: editor('sampler-order'),
    tags: ['response', 'sampler-order'],
    backends: ['kobold'],
    mode: 'text',
    default: [0, 1, 2, 3, 4, 5, 6],
});
export const KOBOLD_MIROSTAT = setting('kobold/mirostat', {
    label: text`Mode`,
    control: range(0, 2, 1),
    tags: ['response', 'sampling', 'mirostat'],
    backends: ['kobold'],
    mode: 'text',
    help: text`0 is off, 1 is Mirostat 1, 2 is Mirostat 2.`,
    default: 0,
});
export const KOBOLD_MIROSTAT_TAU = setting('kobold/mirostat_tau', {
    label: text`Tau`,
    control: range(0, 20, 0.01),
    tags: ['response', 'sampling', 'mirostat'],
    backends: ['kobold'],
    mode: 'text',
    default: 5,
});
export const KOBOLD_MIROSTAT_ETA = setting('kobold/mirostat_eta', {
    label: text`Eta`,
    control: range(0, 1, 0.01),
    tags: ['response', 'sampling', 'mirostat'],
    backends: ['kobold'],
    mode: 'text',
    default: 0.1,
});
export const KOBOLD_USE_DEFAULT_BADWORDSIDS = setting('kobold/use_default_badwordsids', {
    label: text`Ban the end token`,
    control: toggle(),
    tags: ['response', 'request'],
    backends: ['kobold'],
    mode: 'text',
    help: text`The model can’t end the reply early.`,
    default: false,
});
export const KOBOLD_GRAMMAR = setting('kobold/grammar', {
    label: text`Grammar`,
    control: code('grammar'),
    tags: ['response', 'constraints'],
    backends: ['kobold'],
    mode: 'text',
    default: '',
});
export const KOBOLD_SEED = setting('kobold/seed', {
    label: text`Seed`,
    control: number(-1),
    tags: ['response', 'request'],
    backends: ['kobold'],
    mode: 'text',
    help: text`-1 picks one at random.`,
    default: -1,
});
export const KOBOLD_GUI_SETTINGS = setting('kobold/gui_settings', {
    label: text`Use the server’s own settings`,
    control: toggle(),
    tags: ['response', 'request'],
    backends: ['kobold'],
    mode: 'text',
    help: text`The server’s sampler settings replace these.`,
    default: true,
});
// Instruct defaults match the Plain template: with no template, the chat is formatted as `Name: text` lines with
// instruct mode off, matching upstream's default. Fallback sequences (system, first/last message, quiet reply
// start) default to the sequence they stand in for.
export const INSTRUCT_WRAP = setting('instruct/wrap', {
    label: text`Put each sequence on its own line`,
    control: toggle(),
    tags: ['formatting', 'instruct'],
    default: false,
});
export const INSTRUCT_MACRO = setting('instruct/macro', {
    label: text`Fill in macros`,
    control: toggle(),
    tags: ['formatting', 'instruct'],
    default: true,
});
export const INSTRUCT_STORY_STRING_PREFIX = setting('instruct/story_string_prefix', {
    label: text`Before the story string`,
    control: prompt(),
    tags: ['formatting', 'instruct'],
    default: '',
});
export const INSTRUCT_STORY_STRING_SUFFIX = setting('instruct/story_string_suffix', {
    label: text`After the story string`,
    control: prompt(),
    tags: ['formatting', 'instruct'],
    default: '',
});
export const INSTRUCT_INPUT_SEQUENCE = setting('instruct/input_sequence', {
    label: text`Before your messages`,
    control: prompt(),
    tags: ['formatting', 'instruct'],
    default: '',
});
export const INSTRUCT_INPUT_SUFFIX = setting('instruct/input_suffix', {
    label: text`After your messages`,
    control: prompt(),
    tags: ['formatting', 'instruct'],
    default: '\n',
});
export const INSTRUCT_OUTPUT_SEQUENCE = setting('instruct/output_sequence', {
    label: text`Before the character’s messages`,
    control: prompt(),
    tags: ['formatting', 'instruct'],
    default: '',
});
export const INSTRUCT_OUTPUT_SUFFIX = setting('instruct/output_suffix', {
    label: text`After the character’s messages`,
    control: prompt(),
    tags: ['formatting', 'instruct'],
    default: '\n',
});
export const INSTRUCT_SYSTEM_SEQUENCE = setting('instruct/system_sequence', {
    label: text`Before system messages`,
    control: prompt(),
    tags: ['formatting', 'instruct'],
    help: text`Unset uses the one before your messages.`,
    defaultFrom: 'instruct/input_sequence',
});
export const INSTRUCT_SYSTEM_SUFFIX = setting('instruct/system_suffix', {
    label: text`After system messages`,
    control: prompt(),
    tags: ['formatting', 'instruct'],
    help: text`Unset uses the one after your messages.`,
    defaultFrom: 'instruct/input_suffix',
});
export const INSTRUCT_LAST_SYSTEM_SEQUENCE = setting('instruct/last_system_sequence', {
    label: text`Before the last system message`,
    control: prompt(),
    tags: ['formatting', 'instruct'],
    help: text`Unset uses the one before the character’s messages.`,
    defaultFrom: 'instruct/output_sequence',
});
export const INSTRUCT_USER_ALIGNMENT_MESSAGE = setting('instruct/user_alignment_message', {
    label: text`First user message`,
    control: prompt(),
    tags: ['formatting', 'instruct'],
    help: text`Sent first if the chat starts with the character, for models that need the user to start.`,
    default: '',
});
export const INSTRUCT_STOP_SEQUENCE = setting('instruct/stop_sequence', {
    label: text`Stop at`,
    control: prompt(),
    tags: ['formatting', 'instruct'],
    help: text`Text that ends the reply.`,
    default: '',
});
export const INSTRUCT_FIRST_OUTPUT_SEQUENCE = setting('instruct/first_output_sequence', {
    label: text`Before the character’s first message`,
    control: prompt(),
    tags: ['formatting', 'instruct'],
    help: text`Unset uses the one before the character’s messages.`,
    defaultFrom: 'instruct/output_sequence',
});
export const INSTRUCT_LAST_OUTPUT_SEQUENCE = setting('instruct/last_output_sequence', {
    label: text`Before the reply`,
    control: prompt(),
    tags: ['formatting', 'instruct'],
    help: text`Unset uses the one before the character’s messages.`,
    defaultFrom: 'instruct/output_sequence',
});
export const INSTRUCT_FIRST_INPUT_SEQUENCE = setting('instruct/first_input_sequence', {
    label: text`Before your first message`,
    control: prompt(),
    tags: ['formatting', 'instruct'],
    help: text`Unset uses the one before your messages.`,
    defaultFrom: 'instruct/input_sequence',
});
export const INSTRUCT_LAST_INPUT_SEQUENCE = setting('instruct/last_input_sequence', {
    label: text`Before your last message`,
    control: prompt(),
    tags: ['formatting', 'instruct'],
    help: text`Unset uses the one before your messages.`,
    defaultFrom: 'instruct/input_sequence',
});
export const INSTRUCT_SKIP_EXAMPLES = setting('instruct/skip_examples', {
    label: text`Leave examples unformatted`,
    control: toggle(),
    tags: ['formatting', 'instruct', 'examples'],
    default: true,
});
export const INSTRUCT_NAMES_BEHAVIOR = setting('instruct/names_behavior', {
    label: text`Names`,
    control: choice([
        option('none', text`Never`),
        option('force', text`In groups and for past personas`),
        option('always', text`Always`),
    ]),
    tags: ['formatting', 'instruct'],
    help: text`When each message starts with its sender’s name.`,
    default: 'always',
});
export const INSTRUCT_NAME_REPLY = setting('instruct/name_reply', {
    label: text`Name the reply`,
    control: toggle(),
    tags: ['formatting', 'instruct'],
    help: text`Starts the reply with the character’s name, where names are included. Replies started by a bias, and NovelAI’s, are always named.`,
    default: true,
});
export const INSTRUCT_SEQUENCES_AS_STOP_STRINGS = setting('instruct/sequences_as_stop_strings', {
    label: text`Stop at sequences`,
    control: toggle(),
    tags: ['formatting', 'instruct'],
    help: text`The reply ends where the model writes one of the sequences.`,
    default: true,
});
// Shared by text and chat completion, like sysprompt/* and user_prompt_bias, but formatted differently:
// - text completion: example_separator before each example block, chat_start after the examples.
// - chat completion: each as a system message (groups use chat/new_group_chat_prompt for chat_start); the system
//   prompt at the `system_prompt` marker, post-history instructions at `post_history_instructions`, and
//   user_prompt_bias as the start of the reply.
export const CONTEXT_EXAMPLE_SEPARATOR = setting('context/example_separator', {
    label: text`Between examples`,
    control: prompt(),
    tags: ['formatting', 'context-template', 'examples'],
    default: '***',
});
export const CONTEXT_CHAT_START = setting('context/chat_start', {
    label: text`Before the chat`,
    control: prompt(),
    tags: ['formatting', 'context-template'],
    default: '***',
});
export const CONTEXT_USE_STOP_STRINGS = setting('context/use_stop_strings', {
    label: text`Stop at the separators`,
    control: toggle(),
    tags: ['formatting', 'context-template'],
    default: true,
});
export const CONTEXT_NAMES_AS_STOP_STRINGS = setting('context/names_as_stop_strings', {
    label: text`Stop at names`,
    control: toggle(),
    tags: ['formatting', 'context-template'],
    help: text`The reply ends where the model writes a name followed by a colon.`,
    default: true,
});
// Text completion adds a newline stop string when true.
export const CONTEXT_SINGLE_LINE = setting('context/single_line', {
    label: text`One line per reply`,
    control: toggle(),
    tags: ['formatting', 'context-template'],
    default: false,
});
export const CONTEXT_STORY_STRING_POSITION = setting('context/story_string_position', {
    label: text`Story string position`,
    control: choice([
        option('in_prompt', text`At the top`),
        option('in_chat', text`In the chat, at a depth`),
    ]),
    tags: ['formatting', 'context-template'],
    default: 'in_prompt',
});
export const CONTEXT_STORY_STRING_DEPTH = setting('context/story_string_depth', {
    label: text`Story string depth`,
    control: number(0),
    tags: ['formatting', 'context-template'],
    unit: text`messages`,
    default: 1,
});
export const CONTEXT_STORY_STRING_ROLE = setting('context/story_string_role', {
    label: text`Story string role`,
    control: choice([
        option('system', text`System`),
        option('user', text`User`),
        option('assistant', text`Assistant`),
    ]),
    tags: ['formatting', 'context-template'],
    default: 'system',
});
export const CONTEXT_PROMPTS = setting('context/prompts', {
    label: text`Story string parts`,
    control: editor('prompts'),
    tags: ['formatting', 'context-template'],
    default: [
        {
            identifier: 'extension_prompts_before',
            name: 'Extension Prompts (before)',
            marker: true,
            prefix: '',
            suffix: '\n',
            when: { not: { empty: 'extension_prompts_before' } },
        },
        {
            identifier: 'system_prompt',
            name: 'System Prompt',
            marker: true,
            prefix: '',
            suffix: '\n',
            when: { not: { empty: 'system_prompt' } },
        },
        {
            identifier: 'world_info_before',
            name: 'World Info (before)',
            marker: true,
            prefix: '',
            suffix: '\n',
            when: { not: { empty: 'world_info_before' } },
        },
        {
            identifier: 'char_description',
            name: 'Char Description',
            marker: true,
            prefix: '',
            suffix: '\n',
            when: { not: { empty: 'char_description' } },
        },
        {
            identifier: 'char_personality',
            name: 'Char Personality',
            marker: true,
            prefix: '{{char}}\'s personality: ',
            suffix: '\n',
            when: { not: { empty: 'char_personality' } },
        },
        {
            identifier: 'scenario',
            name: 'Scenario',
            marker: true,
            prefix: 'Scenario: ',
            suffix: '\n',
            when: { not: { empty: 'scenario' } },
        },
        {
            identifier: 'world_info_after',
            name: 'World Info (after)',
            marker: true,
            prefix: '',
            suffix: '\n',
            when: { not: { empty: 'world_info_after' } },
        },
        {
            identifier: 'persona_description',
            name: 'Persona Description',
            marker: true,
            prefix: '',
            suffix: '\n',
            when: { not: { empty: 'persona_description' } },
        },
        {
            identifier: 'extension_prompts_after',
            name: 'Extension Prompts (after)',
            marker: true,
            prefix: '',
            suffix: '\n',
            when: { not: { empty: 'extension_prompts_after' } },
        },
    ],
});
export const CONTEXT_PROMPT_ORDER = setting('context/prompt_order', {
    label: text`Story string order`,
    control: editor('prompt-order'),
    tags: ['formatting', 'context-template'],
    default: [
        { identifier: 'extension_prompts_before', enabled: true },
        { identifier: 'system_prompt', enabled: true },
        { identifier: 'world_info_before', enabled: true },
        { identifier: 'char_description', enabled: true },
        { identifier: 'char_personality', enabled: true },
        { identifier: 'scenario', enabled: true },
        { identifier: 'world_info_after', enabled: true },
        { identifier: 'persona_description', enabled: true },
        { identifier: 'extension_prompts_after', enabled: true },
    ],
});
export const SYSPROMPT_CONTENT = setting('sysprompt/content', {
    label: text`System prompt`,
    control: prompt(),
    tags: ['prompts', 'system-prompt'],
    default: 'Write {{char}}\'s next reply in a fictional chat between {{char}} and {{user}}.',
});
export const SYSPROMPT_POST_HISTORY = setting('sysprompt/post_history', {
    label: text`After the chat`,
    control: prompt(),
    tags: ['prompts', 'system-prompt'],
    help: text`Sent after the chat history.`,
    default: '',
});
export const SYSPROMPT_ENABLED = setting('sysprompt/enabled', {
    label: text`Use the system prompt`,
    control: toggle(),
    tags: ['prompts', 'system-prompt'],
    default: true,
});
export const REASONING_PREFIX = setting('reasoning/prefix', {
    label: text`Reasoning starts with`,
    control: prompt(),
    tags: ['formatting', 'reasoning'],
    default: '<think>',
});
export const REASONING_SUFFIX = setting('reasoning/suffix', {
    label: text`Reasoning ends with`,
    control: prompt(),
    tags: ['formatting', 'reasoning'],
    default: '</think>',
});
export const REASONING_SEPARATOR = setting('reasoning/separator', {
    label: text`Between reasoning and reply`,
    control: prompt(),
    tags: ['formatting', 'reasoning'],
    default: '\n',
});
export const REASONING_AUTO_PARSE = setting('reasoning/auto_parse', {
    label: text`Find reasoning in replies`,
    control: toggle(),
    tags: ['formatting', 'reasoning'],
    default: false,
});
export const REASONING_ADD_TO_PROMPTS = setting('reasoning/add_to_prompts', {
    label: text`Send reasoning back`,
    control: toggle(),
    tags: ['formatting', 'reasoning'],
    default: false,
});
export const REASONING_AUTO_EXPAND = setting('reasoning/auto_expand', {
    label: text`Expand reasoning`,
    control: toggle(),
    tags: ['chat', 'reasoning'],
    default: false,
});
export const REASONING_SHOW_HIDDEN = setting('reasoning/show_hidden', {
    label: text`Show that reasoning was hidden`,
    control: toggle(),
    tags: ['chat', 'reasoning'],
    default: false,
});
export const REASONING_MAX_ADDITIONS = setting('reasoning/max_additions', {
    label: text`Replies with reasoning sent back`,
    control: number(0, 999),
    tags: ['formatting', 'reasoning'],
    help: text`0 for none.`,
    default: 1,
});
export const THEME_MAIN_TEXT_COLOR = setting('theme/main_text_color', {
    token: '--SmartThemeBodyColor',
    label: text`Text`,
    control: color(),
    tags: ['appearance', 'colors'],
    default: 'rgba(220, 220, 210, 1)',
});
export const THEME_ITALICS_TEXT_COLOR = setting('theme/italics_text_color', {
    token: '--SmartThemeEmColor',
    label: text`Italics`,
    control: color(),
    tags: ['appearance', 'colors'],
    default: 'rgba(145, 145, 145, 1)',
});
export const THEME_UNDERLINE_TEXT_COLOR = setting('theme/underline_text_color', {
    token: '--SmartThemeUnderlineColor',
    label: text`Underlined text`,
    control: color(),
    tags: ['appearance', 'colors'],
    default: 'rgba(188, 231, 207, 1)',
});
export const THEME_QUOTE_TEXT_COLOR = setting('theme/quote_text_color', {
    token: '--SmartThemeQuoteColor',
    label: text`Quotes`,
    control: color(),
    tags: ['appearance', 'colors'],
    default: 'rgba(225, 138, 36, 1)',
});
export const THEME_MACRO_COLORS = setting('theme/macro_colors', {
    label: text`Macros`,
    control: editor('macro-colors'),
    tags: ['appearance', 'colors'],
    default: { scheme: 'spread', seed: 250, chroma: 0.14, overrides: {} },
});
export const THEME_BLUR_TINT_COLOR = setting('theme/blur_tint_color', {
    token: '--SmartThemeBlurTintColor',
    label: text`Panels`,
    control: color(),
    tags: ['appearance', 'colors'],
    default: 'rgba(23, 23, 23, 1)',
});
export const THEME_CHAT_TINT_COLOR = setting('theme/chat_tint_color', {
    token: '--SmartThemeChatTintColor',
    label: text`Chat`,
    control: color(),
    tags: ['appearance', 'colors'],
    default: 'rgba(23, 23, 23, 1)',
});
export const THEME_USER_MES_BLUR_TINT_COLOR = setting('theme/user_mes_blur_tint_color', {
    token: '--SmartThemeUserMesBlurTintColor',
    label: text`Your messages`,
    control: color(),
    tags: ['appearance', 'colors'],
    default: 'rgba(30, 30, 30, 0.9)',
});
export const THEME_BOT_MES_BLUR_TINT_COLOR = setting('theme/bot_mes_blur_tint_color', {
    token: '--SmartThemeBotMesBlurTintColor',
    label: text`Character messages`,
    control: color(),
    tags: ['appearance', 'colors'],
    default: 'rgba(30, 30, 30, 0.9)',
});
export const THEME_SHADOW_COLOR = setting('theme/shadow_color', {
    token: '--SmartThemeShadowColor',
    label: text`Text shadow`,
    control: color(),
    tags: ['appearance', 'colors'],
    default: 'rgba(0, 0, 0, 1)',
});
export const THEME_SHADOW_WIDTH = setting('theme/shadow_width', {
    token: '--shadowWidth',
    label: text`Text shadow width`,
    control: range(0, 5, 1),
    tags: ['appearance', 'layout'],
    unit: text`px`,
    default: 2,
});
export const THEME_BORDER_COLOR = setting('theme/border_color', {
    token: '--SmartThemeBorderColor',
    label: text`Borders`,
    control: color(),
    tags: ['appearance', 'colors'],
    default: 'rgba(0, 0, 0, 0.5)',
});
export const THEME_FONT_SCALE = setting('theme/font_scale', {
    token: '--fontScale',
    label: text`Text size`,
    control: range(0.5, 1.5, 0.01),
    tags: ['appearance', 'layout'],
    default: 1,
});
// Every picture grid's least picture width.
export const THEME_THUMBNAIL_SIZE = setting('theme/thumbnail_size', {
    token: '--st-thumbnail',
    tokenUnit: 'px',
    label: text`Picture size`,
    control: range(60, 480, 1),
    tags: ['appearance', 'layout'],
    unit: text`px`,
    default: 128,
});
export const THEME_CLIP_BEHIND_OVERLAYS = setting('theme/clip_behind_overlays', {
    label: text`Hide what is behind open panels`,
    control: toggle(),
    tags: ['appearance', 'layout'],
    default: false,
});
export const THEME_AVATAR_STYLE = setting('theme/avatar_style', {
    label: text`Avatar shape`,
    control: choice([
        option('circle', text`Circle`),
        option('square', text`Square`),
        option('rounded', text`Rounded`),
        option('rectangle', text`Rectangle`),
    ]),
    tags: ['appearance', 'layout'],
    default: 'circle',
});
export const THEME_CHAT_DISPLAY = setting('theme/chat_display', {
    label: text`Message style`,
    control: choice([
        option('flat', text`Flat`),
        option('bubbles', text`Bubbles`),
        option('document', text`Document`),
    ]),
    tags: ['appearance', 'layout'],
    default: 'flat',
});
export const THEME_TOASTR_POSITION = setting('theme/toastr_position', {
    label: text`Notices`,
    control: choice([
        option('top_left', text`Top left`),
        option('top_center', text`Top center`),
        option('top_right', text`Top right`),
        option('bottom_left', text`Bottom left`),
        option('bottom_center', text`Bottom center`),
        option('bottom_right', text`Bottom right`),
    ]),
    tags: ['appearance', 'layout'],
    default: 'top_center',
});
export const THEME_DRAWER_BAR_POSITION = setting('theme/drawer_bar_position', {
    label: text`Menu bar`,
    control: choice(SIDES),
    tags: ['appearance', 'layout'],
    default: 'top',
});
export const THEME_DRAWER_BAR_POSITION_MOBILE = setting('theme/drawer_bar_position_mobile', {
    label: text`Menu bar on phones`,
    control: choice(SIDES),
    tags: ['appearance', 'layout'],
    default: 'top',
});
// The chat column's width, centered in the chat's group. Kept under the name of the former cap, chat_width_max, so its
// stored values stay; the percentage setting 'theme/chat_width' is gone.
export const THEME_CHAT_WIDTH = setting('theme/chat_width_max', {
    label: text`Chat width`,
    control: number(20, 500),
    tags: ['appearance', 'layout'],
    unit: text`characters`,
    default: 120,
});
export const THEME_CUSTOM_CSS = setting('theme/custom_css', {
    label: text`Custom CSS`,
    control: code('css'),
    tags: ['appearance', 'custom-css'],
    default: '',
});
export const THEME_REDUCED_MOTION = setting('theme/reduced_motion', {
    label: text`Reduce motion`,
    control: toggle(),
    tags: ['appearance', 'layout'],
    default: false,
});
export const THEME_MEDIA_DISPLAY = setting('theme/media_display', {
    label: text`Attachments`,
    control: choice([
        option('list', text`List`),
        option('gallery', text`Gallery`),
    ]),
    tags: ['appearance', 'layout'],
    default: 'list',
});
export const THEME_EXPAND_MESSAGE_ACTIONS = setting('theme/expand_message_actions', {
    label: text`Show all message buttons`,
    control: toggle(),
    tags: ['appearance', 'layout'],
    default: false,
});
export const ALWAYS_ALLOW_CUSTOM_CSS = setting('always_allow_custom_css', {
    label: text`Allow characters’ own CSS`,
    control: toggle(),
    tags: ['appearance', 'custom-css'],
    default: false,
});
export const AUTO_CONTINUE = setting('auto_continue', {
    label: text`Auto-continue`,
    control: editor('auto-continue'),
    tags: ['chat'],
    help: text`Continues replies shorter than a target length.`,
    default: { enabled: false, allow_chat_completions: false, target_length: 400 },
    combine: 'merge',
});
export const AUTO_SAVE_MSG_EDITS = setting('auto_save_msg_edits', {
    label: text`Save edits as you type`,
    control: toggle(),
    tags: ['chat', 'editing'],
    default: false,
});
export const AUTO_SWIPE = setting('auto_swipe', {
    label: text`Auto-swipe`,
    control: toggle(),
    tags: ['chat', 'auto-swipe'],
    help: text`Swipes again when a reply is too short or has blocked words.`,
    default: false,
});
export const AUTO_SWIPE_BLACKLIST = setting('auto_swipe_blacklist', {
    label: text`Blocked words`,
    control: list(),
    tags: ['chat', 'auto-swipe'],
    default: [],
});
export const AUTO_SWIPE_BLACKLIST_THRESHOLD = setting('auto_swipe_blacklist_threshold', {
    label: text`Blocked words to swipe on`,
    control: number(0),
    tags: ['chat', 'auto-swipe'],
    default: 2,
});
export const AUTO_SWIPE_MINIMUM_LENGTH = setting('auto_swipe_minimum_length', {
    label: text`Shortest reply`,
    control: number(0),
    tags: ['chat', 'auto-swipe'],
    unit: text`characters`,
    default: 0,
});
export const AUX_FIELD = setting('aux_field', {
    label: text`Extra field`,
    control: choice([
        option('character_version', text`Version`),
        option('creator', text`Creator`),
    ]),
    tags: ['characters'],
    help: text`Shown under each character’s name.`,
    default: 'character_version',
});
export const CHAR_INFO_FULLSCREEN = setting('charInfoFullscreen', {
    label: text`Full-screen character panel`,
    control: toggle(),
    tags: ['appearance', 'layout'],
    default: false,
});
export const CHAT_TRUNCATION = setting('chat_truncation', {
    label: text`Messages loaded`,
    control: range(0, 1000, 5),
    tags: ['chat'],
    help: text`0 loads the whole chat.`,
    default: 100,
});
export const CONFIRM_MESSAGE_DELETE = setting('confirm_message_delete', {
    label: text`Confirm deleting messages`,
    control: toggle(),
    tags: ['chat', 'editing'],
    default: true,
});
export const CONTINUE_ON_SEND = setting('continue_on_send', {
    label: text`Send empty to continue`,
    control: toggle(),
    tags: ['chat'],
    help: text`Sending an empty message continues the last reply.`,
    default: false,
});
export const CUSTOM_STOPPING_STRINGS = setting('custom_stopping_strings', {
    label: text`Stop strings`,
    control: line(),
    tags: ['response', 'constraints'],
    help: text`Quoted texts in square brackets, like ["\\n", "User:"]. The reply ends at any of them.`,
    default: '',
});
export const CUSTOM_STOPPING_STRINGS_MACRO = setting('custom_stopping_strings_macro', {
    label: text`Fill in macros in stop strings`,
    control: toggle(),
    tags: ['response', 'constraints'],
    default: true,
});
export const EDITOR_TOOLBAR = setting('editor_toolbar', {
    label: text`Toolbar`,
    control: editor('toolbar'),
    tags: ['chat', 'editing'],
    default: [],
});
export const ENABLE_MD_HOTKEYS = setting('enable_md_hotkeys', {
    label: text`Formatting shortcuts`,
    control: toggle(),
    tags: ['chat', 'editing'],
    default: false,
});
export const ENCODE_TAGS = setting('encode_tags', {
    label: text`Show HTML tags as text`,
    control: toggle(),
    tags: ['chat'],
    default: false,
});
export const EXTERNAL_MEDIA_ALLOWED_OVERRIDES = setting('external_media_allowed_overrides', {
    label: text`Allow outside media for`,
    control: pick('characters', { many: true }),
    tags: ['chat', 'media'],
    default: [],
});
export const EXTERNAL_MEDIA_FORBIDDEN_OVERRIDES = setting('external_media_forbidden_overrides', {
    label: text`Block outside media for`,
    control: pick('characters', { many: true }),
    tags: ['chat', 'media'],
    default: [],
});
export const FASTUI_BG_COLOR = setting('fastui_bg_color', {
    label: text`Background without blur`,
    control: color(),
    tags: ['appearance', 'colors'],
});
export const FORBID_EXTERNAL_MEDIA = setting('forbid_external_media', {
    label: text`Block outside media`,
    control: toggle(),
    tags: ['chat', 'media'],
    help: text`Images and other media from other sites aren’t loaded.`,
    default: true,
});
export const FORBID_LINKED_LOREBOOKS = setting('forbid_linked_lorebooks', {
    label: text`Ignore books linked by characters`,
    control: toggle(),
    tags: ['lorebooks'],
    default: true,
});
export const FUZZY_SEARCH = setting('fuzzy_search', {
    label: text`Fuzzy search`,
    control: toggle(),
    tags: ['characters'],
    help: text`Finds names that are close to what you type.`,
    default: false,
});
export const KEYBINDINGS = setting('keybindings', {
    label: text`Shortcuts`,
    control: editor('keybindings'),
    tags: ['chat', 'editing'],
    default: {},
});
export const MARKDOWN_ESCAPE_STRINGS = setting('markdown_escape_strings', {
    label: text`Keep as typed`,
    control: line(),
    tags: ['chat'],
    help: text`Characters not read as formatting, separated by commas.`,
    default: '',
});
export const MEDIA_AUTOPLAY = setting('media_autoplay', {
    label: text`Autoplay media`,
    control: toggle(),
    tags: ['chat', 'sounds'],
    default: false,
});
export const MEDIA_VOLUME = setting('media_volume', {
    label: text`Volume`,
    control: range(0, 100, 1),
    tags: ['chat', 'sounds'],
    unit: text`%`,
    default: 50,
});
export const PIN_EXAMPLES = setting('pin_examples', {
    label: text`Always send examples`,
    control: toggle(),
    tags: ['prompts', 'examples'],
    help: text`Examples stay even when the context is full.`,
    default: false,
});
export const PLAY_MESSAGE_SOUND = setting('play_message_sound', {
    label: text`Sound on new messages`,
    control: toggle(),
    tags: ['chat', 'sounds'],
    default: false,
});
export const PLAY_SOUND_UNFOCUSED = setting('play_sound_unfocused', {
    label: text`Only when the window is in the background`,
    control: toggle(),
    tags: ['chat', 'sounds'],
    default: true,
});
export const PREFER_CHARACTER_JAILBREAK = setting('prefer_character_jailbreak', {
    label: text`Prefer the character’s instructions`,
    control: toggle(),
    tags: ['prompts', 'system-prompt'],
    help: text`The character’s post-history instructions replace yours.`,
    default: true,
});
export const PREFER_CHARACTER_PROMPT = setting('prefer_character_prompt', {
    label: text`Prefer the character’s system prompt`,
    control: toggle(),
    tags: ['prompts', 'system-prompt'],
    default: true,
});
export const REQUEST_TOKEN_PROBABILITIES = setting('request_token_probabilities', {
    label: text`Ask for token odds`,
    control: toggle(),
    tags: ['response', 'request'],
    default: false,
});
export const SAMPLER_SELECT = setting('sampler_select', {
    label: text`Shown samplers`,
    control: editor('sampler-select'),
    tags: ['response', 'sampler-order'],
});
export const SEND_ON_ENTER = setting('send_on_enter', {
    label: text`Send with Enter`,
    control: choice([
        option('disabled', text`Never`),
        option('auto', text`On computers`),
        option('enabled', text`Always`),
    ]),
    tags: ['chat', 'editing'],
    default: 'auto',
});
// When true, use the context size reported by the text completion backend, if it reports one.
export const CONTEXT_SIZE_DERIVED = setting('context_size_derived', {
    label: text`Use the server’s context size`,
    control: toggle(),
    tags: ['response', 'length'],
    default: false,
});
export const STREAM_FADE_IN = setting('stream_fade_in', {
    label: text`Fade in streamed text`,
    control: toggle(),
    tags: ['chat', 'streaming'],
    default: false,
});
export const STREAMING_FPS = setting('streaming_fps', {
    label: text`Streamed text updates`,
    control: range(5, 100, 5),
    tags: ['chat', 'streaming'],
    unit: text`per second`,
    default: 30,
});
export const STRIP_EXAMPLES = setting('strip_examples', {
    label: text`Never send examples`,
    control: toggle(),
    tags: ['prompts', 'examples'],
    default: false,
});
// The kit's tabs read it (Kit.iconsOnly, from its token).
export const TAB_ICONS_ONLY = setting('tab_icons_only', {
    token: '--st-icons-only',
    label: text`Icons only on tabs`,
    control: toggle(),
    tags: ['appearance', 'layout'],
    default: false,
});
export const TAG_SORT_MODE = setting('tag_sort_mode', {
    label: text`Sort tags`,
    control: choice([
        option('manual', text`By hand`),
        option('alphabetical', text`Alphabetically`),
        option('by_entries', text`By use`),
    ]),
    tags: ['characters'],
    default: 'manual',
});
export const TOKEN_PADDING = setting('token_padding', {
    label: text`Spare tokens`,
    control: number(-2048, 2048),
    tags: ['response', 'length'],
    unit: text`tokens`,
    help: text`Room kept free in the context when counting is only estimated.`,
    default: 64,
});
export const TOKENIZER = setting('tokenizer', {
    label: text`Token counting`,
    control: pick('tokenizers'),
    tags: ['response', 'length'],
    default: 'best_match',
});
export const USER_PROMPT_BIAS = setting('user_prompt_bias', {
    label: text`Start replies with`,
    control: prompt(),
    tags: ['prompts', 'prompt-list'],
    default: '',
});
export const ACTIVE_CHARACTER = setting('active_character', { state: true });
export const ACTIVE_GROUP = setting('active_group', { state: true });
export const CHAR_INFO_TAB = setting('char_info/tab', { editsAt: 'first', view: true });
// `{ avatar, id, order }`: greeting shown in the tab's character editor (src/tab-views.js, `showEditorGreeting`).
export const CHAR_INFO_GREETING = setting('char_info/greeting', { editsAt: 'first', view: true });
export const CHARACTER_LIST = listView('character_list');
export const GROUP_CANDIDATES = listView('group_candidates');
export const GROUP_MEMBERS = listView('group_members', { sortField: 'member' });
// Group id the group editor lists belong to ('' for a new group); a different id resets those lists.
export const GROUP_EDITOR_GROUP = setting('group_editor/group', { editsAt: 'first', view: true });
export const FEATHERLESS_MODELS_PAGE_SIZE = setting('featherless_models/page_size', { editsAt: 'first', view: true });
