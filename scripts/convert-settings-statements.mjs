// One-off: converts each user's settings from the format the app wrote before statement lists (14c3ba8db: the user's
// and presets' `o:` fields, `{ overrides }` maps at places, a chat's `setting:` keys) to the settings as they are now
// (docs/design/settings.md). Run it once on the data, with the server stopped, then delete it.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = `Usage: bun scripts/convert-settings-statements.mjs --data-root <data folder> [--user <handle>] [--dry-run]
Converts, in each user folder holding a store/ (or only --user's), the settings stored in the format before statement
lists to the settings as they are now: the user's o: fields, each preset's o: fields, the { overrides } maps at tabs,
devices, worlds, characters, groups and bookmarks, the characters' and groups' settings kept for those not in the
library, and each chat's setting: keys at its root and at its messages. A statement list the app wrote since is kept,
first, as it is newer. Where a save by the app since deleted the user's or a preset's o: fields or replaced a place's
map, the newest values they had are read from the store's history and converted too, and the save's statement of the
same setting gives way to them where it says the default. A proxy password stated becomes a secret in secrets.json,
and a connection to a URL the user gives states its key's active secret, which it no longer falls back to. Each logit bias list becomes a preset stating its entries,
switched on where a level chose it (where a save by the app since 337ba42b0 deleted the lists or the user's choice,
from history), and the world the lorebook editor last opened becomes the user's world_info/last_opened. What else each conversion does is said where it is made below. Only data in the former format
is converted, and it is deleted once converted, so running it again changes nothing. --dry-run prints what would
change and writes nothing. Run it with the server stopped.`;

const { values: args } = parseArgs({ options: { 'data-root': { type: 'string' }, user: { type: 'string' }, 'dry-run': { type: 'boolean' } } });
const dataRoot = args['data-root'];
const dry = args['dry-run'] === true;
if (!dataRoot) {
    console.error(USAGE);
    process.exit(1);
}

const { setConfigFilePath } = await import('../src/util.js');
setConfigFilePath(path.join(ROOT, 'default', 'config.yaml'));
const { loadEngine } = await import('../engine/load.js');
const { STORE_DIR, closeUserStores, setStoreEngine, userStore } = await import('../src/user-stores.js');
const { CHAT_SETTING, CHAT_STATEMENTS, STATEMENT_PREFIX, TYPE, chatStatementsAt } = await import('../src/library-codes.js');
const { basedOn, historyWrites, storedValues, valueRecords } = await import('../src/entity-values.js');
const { USER_LISTS } = await import('../src/settings-model/refs.js');
const { BOOKMARK_FIELD, PLACE_FIELD } = await import('../src/settings-places.js');
const { ORDER, PRESET_LEVEL, VALUE, changed, nameIs, onAspect, resolveField, singleOf, singles, singlesOf } = await import('../src/settings-cascade.js');
const { PLAIN_TEMPLATE, REMOVED_SETTING_PATHS, catalogOf } = await import('../src/settings-model/settings-compat.js');
const { VIEW_SETTINGS, schemaOf, settingAtPage, settingNames } = await import('../public/scripts/setting-schemas.js');
const { holdsSection, presetDraft, presetsFromFiles, switchStatement } = await import('../src/settings-model/presets.js');
const { CHAT_CHOICE, formerRecords, presetOfRecord } = await import('./former-choices.mjs');
const { DEFAULT_LIST, biasKeyOf, biasKeys, biasLists, biasPresetsOf, deletedSelection, deletions, givesBias, lastOpened, putBack, withBiasSwitches } = await import('./logit-bias-presets.mjs');
const { keyOf } = await import('../src/settings-model/keys.js');
const { writeDrafts } = await import('../src/settings-model/model-store.js');
const { processesHolding } = await import('../src/store-processes.js');
const { SPACE } = await import('../src/actor-ids.js');
const { SECRET_KEYS, SecretManager, upstreamActiveSecret } = await import('../src/endpoints/secrets.js');
const { CONNECTION_TYPES, hasModes, typeOfPickers } = await import('../public/scripts/connection-settings.js');
const { FOLDED_CC_KEYS, foldedPrompts } = await import('../src/settings-model/merged-prompts.js');
const { SETTINGS } = await import('../packages/areas/settings/settings-index.js');
const { DERIVED_SEQUENCES } = await import('../src/instruct-template-format.js');
const { valueBefore, withValuesNow } = await import('./setting-values.mjs');

/** @typedef {import('../src/settings-cascade.js').Statement} Statement */
/** @typedef {import('../src/settings-cascade.js').Predicate} Predicate */

const ON = 'on/';
const ORDER_NAMES = 'order/';
const OVERRIDE = 'o:';
/** A level's choice of a section's preset, before presets (54a149325): `b:<section>` at the user, `bundles` in a place's
 * map, `bundle:<section>` in a chat (former-choices.mjs). */
const BUNDLE = 'b:';
const SETTINGS_FIELD = `${STATEMENT_PREFIX}settings`;
const PRESET_STATEMENTS = 'statements';
const ORPHANS = 's:orphans';
const PAGE = 500;

/** @type {Map<string, number>} what was left out, reshaped or kept unconverted, with how many times; reported at the end */
const report = new Map();
const note = (/** @type {string} */ what) => report.set(what, (report.get(what) ?? 0) + 1);

// ---------------------------------------------------------------------------------------------------------------------
// The settings' names. The former format named a setting by the page's path of it (`power_user.…`), by its section and
// file key (`preset.openai/temperature`, `template.instruct/input_sequence`), or by its connection name. Each becomes
// the setting's name, read from the schema; the settings removed since statement lists keep their last names, which
// the conversions below read and then leave out.

/**
 * The settings removed from the schema since statement lists (0eb7cf071 had them), as it listed them. The conversions
 * below read their statements and leave them out.
 * @type {Record<string, { file?: string, sections?: string[], page: string[], default: unknown }>}
 */
const GONE_SETTINGS = Object.freeze({
    'chat/new_chat_prompt': { file: 'new_chat_prompt', sections: ['preset.openai'], page: ['oai_settings.new_chat_prompt'], default: '[Start a new Chat]' },
    'chat/new_example_chat_prompt': { file: 'new_example_chat_prompt', sections: ['preset.openai'], page: ['oai_settings.new_example_chat_prompt'], default: '[Example Chat]' },
    'chat/assistant_prefill': { file: 'assistant_prefill', sections: ['preset.openai'], page: ['oai_settings.assistant_prefill'], default: '' },
    'instruct/system_same_as_user': { file: 'system_same_as_user', sections: ['template.instruct'], page: ['power_user.instruct.system_same_as_user'], default: false },
    'instruct/enabled': { page: ['power_user.instruct.enabled'], default: false },
    'context/always_force_name2': { file: 'always_force_name2', sections: ['template.context'], page: ['power_user.always_force_name2'], default: false },
    collapse_newlines: { page: ['power_user.collapse_newlines'], default: false },
    trim_spaces: { page: ['power_user.trim_spaces'], default: true },
    // Read by `withBiasSwitches` (337ba42b0).
    'chat/bias_preset_selected': { file: 'bias_preset_selected', sections: ['preset.openai'], page: ['oai_settings.bias_preset_selected'], default: 'Default (none)' },
});
/**
 * The connection settings as statement lists had them before a connection was its type, mode, URL, model, secret and
 * the type's options (f318ddff6): each one's page paths and default. The connection change below reads them.
 * @type {Record<string, [string[], unknown]>}
 */
const OLD_CONNECTION = Object.freeze({
    'connection/api': [['main_api'], undefined],
    'connection/chat/source': [['oai_settings.chat_completion_source'], 'openai'],
    'connection/text/source': [['textgenerationwebui_settings.type'], 'ooba'],
    'connection/proxy/url': [['oai_settings.reverse_proxy'], ''],
    'connection/chat/bypass_status_check': [['oai_settings.bypass_status_check'], false],
    'connection/chat/prompt_post_processing': [['oai_settings.custom_prompt_post_processing'], ''],
    'connection/text/bypass_status_check': [['textgenerationwebui_settings.bypass_status_check'], false],
    'connection/kobold/url': [['kai_settings.api_server'], ''],
    'connection/novel/model': [['nai_settings.model_novel'], 'clio-v1'],
    'connection/chat/openai/model': [['oai_settings.openai_model'], 'gpt-6-sol'],
    'connection/chat/claude/model': [['oai_settings.claude_model'], 'claude-sonnet-5-5'],
    'connection/chat/openrouter/model': [['oai_settings.openrouter_model'], 'OR_Website'],
    'connection/chat/openrouter/use_fallback': [['oai_settings.openrouter_use_fallback'], false],
    'connection/chat/openrouter/providers': [['oai_settings.openrouter_providers'], []],
    'connection/chat/openrouter/quantizations': [['oai_settings.openrouter_quantizations'], []],
    'connection/chat/openrouter/allow_fallbacks': [['oai_settings.openrouter_allow_fallbacks'], true],
    'connection/chat/openrouter/middleout': [['oai_settings.openrouter_middleout'], 'on'],
    'connection/chat/ai21/model': [['oai_settings.ai21_model'], 'jamba-large'],
    'connection/chat/mistralai/model': [['oai_settings.mistralai_model'], 'mistral-large-latest'],
    'connection/chat/cohere/model': [['oai_settings.cohere_model'], 'command-r-plus'],
    'connection/chat/perplexity/model': [['oai_settings.perplexity_model'], 'sonar-pro'],
    'connection/chat/groq/model': [['oai_settings.groq_model'], 'llama-3.3-70b-versatile'],
    'connection/chat/chutes/model': [['oai_settings.chutes_model'], 'deepseek-ai/DeepSeek-V3-0324'],
    'connection/chat/siliconflow/model': [['oai_settings.siliconflow_model'], 'deepseek-ai/DeepSeek-V3'],
    'connection/chat/siliconflow/endpoint': [['oai_settings.siliconflow_endpoint'], 'global'],
    'connection/chat/minimax/model': [['oai_settings.minimax_model'], 'MiniMax-M2.7'],
    'connection/chat/minimax/endpoint': [['oai_settings.minimax_endpoint'], 'global'],
    'connection/chat/electronhub/model': [['oai_settings.electronhub_model'], 'gpt-4o-mini'],
    'connection/chat/nanogpt/model': [['oai_settings.nanogpt_model'], 'gpt-4o-mini'],
    'connection/chat/nanogpt/provider': [['oai_settings.nanogpt_provider'], ''],
    'connection/chat/nanogpt/payg_override': [['oai_settings.nanogpt_payg_override'], false],
    'connection/chat/deepseek/model': [['oai_settings.deepseek_model'], 'deepseek-flash'],
    'connection/chat/aimlapi/model': [['oai_settings.aimlapi_model'], 'chatgpt-4o-latest'],
    'connection/chat/xai/model': [['oai_settings.xai_model'], 'grok-3-beta'],
    'connection/chat/pollinations/model': [['oai_settings.pollinations_model'], 'openai'],
    'connection/chat/pollinations/endpoint': [['oai_settings.pollinations_endpoint'], 'authenticated'],
    'connection/chat/moonshot/model': [['oai_settings.moonshot_model'], 'kimi-latest'],
    'connection/chat/fireworks/model': [['oai_settings.fireworks_model'], 'accounts/fireworks/models/kimi-k2-instruct'],
    'connection/chat/cometapi/model': [['oai_settings.cometapi_model'], 'gpt-4o'],
    'connection/chat/custom/model': [['oai_settings.custom_model'], ''],
    'connection/chat/custom/url': [['oai_settings.custom_url'], ''],
    'connection/chat/custom/include_body': [['oai_settings.custom_include_body'], ''],
    'connection/chat/custom/exclude_body': [['oai_settings.custom_exclude_body'], ''],
    'connection/chat/custom/include_headers': [['oai_settings.custom_include_headers'], ''],
    'connection/chat/makersuite/model': [['oai_settings.google_model'], 'gemini-3.8-flash'],
    'connection/chat/vertexai/model': [['oai_settings.vertexai_model'], 'gemini-3.8-flash'],
    'connection/chat/vertexai/auth_mode': [['oai_settings.vertexai_auth_mode'], 'express'],
    'connection/chat/vertexai/region': [['oai_settings.vertexai_region'], 'us-central1'],
    'connection/chat/vertexai/express_project_id': [['oai_settings.vertexai_express_project_id'], ''],
    'connection/chat/zai/model': [['oai_settings.zai_model'], 'glm-4.6'],
    'connection/chat/zai/endpoint': [['oai_settings.zai_endpoint'], 'common'],
    'connection/chat/workers_ai/model': [['oai_settings.workers_ai_model'], '@cf/meta/llama-3.3-70b-instruct-fp8-fast'],
    'connection/chat/workers_ai/account_id': [['oai_settings.workers_ai_account_id'], ''],
    'connection/chat/azure_openai/base_url': [['oai_settings.azure_base_url'], ''],
    'connection/chat/azure_openai/deployment_name': [['oai_settings.azure_deployment_name'], ''],
    'connection/chat/azure_openai/api_version': [['oai_settings.azure_api_version'], '2024-02-15-preview'],
    'connection/chat/azure_openai/model': [['oai_settings.azure_openai_model'], ''],
    'connection/text/mancer/model': [['textgenerationwebui_settings.mancer_model'], 'mytholite'],
    'connection/text/togetherai/model': [['textgenerationwebui_settings.togetherai_model'], 'Gryphe/MythoMax-L2-13b'],
    'connection/text/infermaticai/model': [['textgenerationwebui_settings.infermaticai_model'], ''],
    'connection/text/ollama/model': [['textgenerationwebui_settings.ollama_model'], ''],
    'connection/text/openrouter/model': [['textgenerationwebui_settings.openrouter_model'], 'openrouter/auto'],
    'connection/text/openrouter/providers': [['textgenerationwebui_settings.openrouter_providers'], []],
    'connection/text/openrouter/quantizations': [['textgenerationwebui_settings.openrouter_quantizations'], []],
    'connection/text/openrouter/allow_fallbacks': [['textgenerationwebui_settings.openrouter_allow_fallbacks'], true],
    'connection/text/vllm/model': [['textgenerationwebui_settings.vllm_model'], ''],
    'connection/text/aphrodite/model': [['textgenerationwebui_settings.aphrodite_model'], ''],
    'connection/text/dreamgen/model': [['textgenerationwebui_settings.dreamgen_model'], 'lucid-v1-extra-large/text'],
    'connection/text/tabby/model': [['textgenerationwebui_settings.tabby_model'], ''],
    'connection/text/llamacpp/model': [['textgenerationwebui_settings.llamacpp_model'], ''],
    'connection/text/ooba/model': [['textgenerationwebui_settings.custom_model'], ''],
    'connection/text/featherless/model': [['textgenerationwebui_settings.featherless_model'], ''],
    'connection/text/generic/model': [['textgenerationwebui_settings.generic_model'], ''],
    'connection/text/url': [[], undefined],
    'connection/proxy/password': [['oai_settings.proxy_password'], ''],
});
/** @type {Record<string, { file?: string, sections?: string[], page: string[], default: unknown }>} */
const GONE = Object.freeze({ ...GONE_SETTINGS, ...Object.fromEntries(Object.entries(OLD_CONNECTION).map(([name, [page, value]]) => [name, { page, default: value }])) });

/** @param {string} name */
const isSetting = name => schemaOf(name) !== undefined || Object.hasOwn(GONE, name);
/** The page's paths settings had in the former format that they no longer have, by setting. */
const MOVED_PAGES = Object.freeze({ 'context/single_line': ['power_user.single_line'] });
const GONE_PAGES = new Map([...Object.entries(GONE).map(([name, { page }]) => /** @type {[string, string[]]} */ ([name, page])), ...Object.entries(MOVED_PAGES)]
    .flatMap(([name, page]) => page.map(at => /** @type {[string, string]} */ ([at, name]))));
/** @param {string} at a page's path */
const settingAt = at => GONE_PAGES.get(at) ?? settingAtPage(at);

/** The connection settings statement lists had (`OLD_CONNECTION`) that the conversions read. */
const API = 'connection/api';
const CHAT_SOURCE = 'connection/chat/source';
const TEXT_SOURCE = 'connection/text/source';
const TEXT_URL = 'connection/text/url';
const PROXY_URL = 'connection/proxy/url';
const KOBOLD_URL = 'connection/kobold/url';
/** The connection settings now. */
const TYPE_NOW = 'connection/type';
const MODE_NOW = 'connection/mode';
const URL_NOW = 'connection/url';
const MODEL_NOW = 'connection/model';
const SECRET = 'connection/secret';
if (![TYPE_NOW, MODE_NOW, URL_NOW, MODEL_NOW, SECRET].every(name => schemaOf(name) !== undefined)) throw new Error('the schema has not the connection settings this converter writes');

/** A backend's server, before the one server setting: `connection/text/<backend>/url`. */
const OLD_TEXT_URL = /^connection\/text\/([^/]+)\/url$/;
/** The greeting a tab showed for a character, before the setting `greeting` at the character: `view/greeting/<avatar>`. */
const OLD_GREETING = 'view/greeting/';
const GREETING = 'greeting';
/** Names stored for a section's choice, which no setting has now (presets are switched on): the order of each
 * section's preset list. Their statements are left out. */
const RETIRED = Object.freeze(['power_user.preset_order', 'preset_order']);
/** The world the lorebook editor last opened, the user's `world_info/last_opened` now (a353618c0). */
const LAST_EDITOR_BOOK = 'power_user.wi_last_editor_book';
/** KoboldAI's preset choice, `gui` (KoboldAI's own settings: `KOBOLD_GUI` on) or a preset's name (the preset
 * switched on, `KOBOLD_GUI` off), at the page's path and, before it, at the top level. */
const KOBOLD_CHOICES = Object.freeze(['kai_settings.preset_settings', 'preset_settings']);
const KOBOLD_GUI = /** @type {string} */ (settingAtPage('kai_settings.gui_settings'));

/** Each view setting's former name, and how its value was kept then: as it is, or as text of a number, a boolean or
 * JSON; `folder` text where 'none' stated none. */
/** @type {Record<string, [string, 'same' | 'number' | 'boolean' | 'json' | 'folder']>} */
const OLD_VIEW = Object.freeze({
    'view/panel/right/open': ['panel/right/open', 'same'],
    'view/panel/right/pinned': ['panel/right/pinned', 'same'],
    'view/panel/charInfo/open': ['panel/char_info/open', 'same'],
    'view/panel/charInfo/pinned': ['panel/char_info/pinned', 'same'],
    'view/panel/left/open': ['panel/left/open', 'same'],
    'view/panel/left/pinned': ['panel/left/pinned', 'same'],
    'view/charInfo/tab': ['char_info/tab', 'same'],
    'view/settings/range': ['settings_panel/range', 'same'],
    'view/DrawerOrder': ['drawer_order', 'json'],
    'view/characterList/place': ['character_list/place', 'same'],
    'view/Characters_PerPage': ['character_list/page_size', 'number'],
    'view/characterSearchFormVisible': ['character_list/search_form_visible', 'boolean'],
    'view/characterListTagMode': ['character_list/tag_mode', 'same'],
    'view/characterListRanges': ['character_list/ranges', 'json'],
    'view/characterListFolderCase': ['character_list/folder_case', 'folder'],
    'view/CharacterListRandomSortSeed': ['character_list/random_seed', 'number'],
    'view/characterSearchReadProgress': ['character_list/search_read_progress', 'json'],
    'view/characterListViewId': ['character_list/view_id', 'same'],
    'view/characterListViewName': ['character_list/view_name', 'same'],
    'view/characterListViewDraft': ['character_list/view_draft', 'json'],
    'view/characterListViewApplied': ['character_list/view_applied', 'json'],
    'view/GroupCandidates_PerPage': ['group_candidates/page_size', 'number'],
    'view/GroupMembers_PerPage': ['group_members/page_size', 'number'],
    'view/FeatherlessModels_PerPage': ['featherless_models/page_size', 'number'],
});
/** A list's tag filters, before one value: `view/<list>_tag_<id>` a tag's state, `view/<list>_TagFilterState_<FAV|GROUP>`
 * the favorites' and groups' filters', and `view/<list>_tagname_<id>` a copy of a tag's name, which is dropped. */
const OLD_TAG_FILTER = /^view\/(CharacterList|GroupCandidates|GroupMembers)_(?:tag_(.+)|tagname_.+|TagFilterState_(FAV|GROUP))$/;
const TAG_FILTERS = Object.freeze({ CharacterList: 'character_list/tag_filters', GroupCandidates: 'group_candidates/tag_filters', GroupMembers: 'group_members/tag_filters' });

/** The settings removed before statement lists' conversion (no code read them, or the Extras API's), by their names
 * then and the page's paths of them, under either of which a statement may name one. Their statements are left out. */
const REMOVED_BEFORE = new Set([
    'allow_name1_display', 'allow_name2_display', 'experimental_macro_engine', 'lazy_load', 'macro_text_color',
    'message_token_count_enabled', 'never_resize_avatars', 'context/trim_sentences', 'auto_fix_generated_markdown',
    'console_log_prompts', 'removeXML', 'smooth_streaming', 'smooth_streaming_no_think', 'smooth_streaming_speed',
    'image_overswipe', 'instruct/extensions', 'context/extensions', 'sysprompt/extensions', 'reasoning/extensions',
    'chat/extensions', 'text/extensions', 'kobold/extensions', 'novel/extensions', 'chat/api_url_scale',
    'connection/extras/url', 'connection/extras/auto_connect', 'currentVersion', 'background/animated',
    'background/color', 'background/file', 'background/folders', 'background/thumbnail', 'background/title',
    ...REMOVED_SETTING_PATHS,
]);

/** The settings a kind's files hold under keys of their own, by their former names, `<section>/<key>`. */
const OLD_FILE_NAMES = new Map([...Object.entries(SETTINGS), ...Object.entries(GONE)].flatMap(([name, data]) => {
    const { file, sections = [] } = /** @type {{ file?: string, sections?: string[] }} */ (data);
    return file === undefined ? [] : sections.map(section => /** @type {[string, string]} */ ([`${section}/${file}`, name]));
}));

/** Each setting's former names, for the old prefixes that named it. @type {Map<string, string[]>} */
const OLD_NAMES = new Map();
for (const [old, now] of [...OLD_FILE_NAMES, ...Object.entries(OLD_VIEW).map(([old, [now]]) => [old, now])]) OLD_NAMES.set(now, [...(OLD_NAMES.get(now) ?? []), old]);

/**
 * A setting's name, from the name the former format stored it by. A name none of the ways names one is kept, and
 * reported.
 * @param {string} old
 * @returns {string}
 */
function nameNow(old) {
    if (isSetting(old)) return old;
    if (OLD_TEXT_URL.test(old)) return TEXT_URL;
    const now = OLD_FILE_NAMES.get(old) ?? settingAt(old) ?? OLD_VIEW[old]?.[0];
    if (now !== undefined) return now;
    const list = OLD_TAG_FILTER.exec(old)?.[1];
    if (list !== undefined) return TAG_FILTERS[/** @type {keyof typeof TAG_FILTERS} */ (list)];
    note(`${JSON.stringify(old)} is no setting's name, nor the page's path of one: statements of it kept as they were`);
    return old;
}

/**
 * A view setting's value, from its former name and value: undefined for a name that wasn't a view setting's, null for
 * a value stating none.
 * @param {string} old
 * @param {unknown} value
 * @returns {{ name: string, value: unknown } | null | undefined}
 */
function viewNow(old, value) {
    const [name, kept] = OLD_VIEW[old] ?? [];
    if (name === undefined) return undefined;
    if (kept === 'number') return value === '' || !Number.isFinite(Number(value)) ? null : { name, value: Number(value) };
    if (kept === 'boolean') return { name, value: value === true || value === 'true' };
    if (kept === 'folder') return !value || value === 'none' ? null : { name, value: String(value) };
    if (kept === 'json' && typeof value === 'string') {
        try { return { name, value: JSON.parse(value) }; } catch { return null; }
    }
    return { name, value };
}

/**
 * The settings an old `on/…` or `order/…` name was about: `''` every setting, a name ending in `/` every setting now
 * whose name or former name began with it (the view settings, all under `view/` then, their predicate), else the one
 * setting. Null for a prefix naming no setting now.
 * @param {string} name what follows `on/` or `order/`
 * @returns {Predicate | null}
 */
function predicateOf(name) {
    if (name === '') return true;
    if (!name.endsWith('/')) return nameIs(nameNow(name));
    if (name === 'view/') return VIEW_SETTINGS;
    // The backends' servers, each its own setting under connection/text/<backend>/, are the one setting now.
    const names = settingNames().filter(setting => setting.startsWith(name)
        || OLD_NAMES.get(setting)?.some(old => old.startsWith(name))
        || (setting === TEXT_URL && /^connection\/(text\/([^/]+\/)?)?$/.test(name)));
    if (!names.length) return null;
    return names.length === 1 ? nameIs(names[0]) : { or: names.map(setting => nameIs(setting)) };
}

/**
 * How specific an old name was: the cascade read a place's `<name>`, then its prefixes, longest first, then `''`.
 * @param {string} name
 */
const rankOf = name => (name === '' ? 0 : name.endsWith('/') ? name.length : Number.MAX_SAFE_INTEGER);

// ---------------------------------------------------------------------------------------------------------------------
// The former format's maps as statement lists.

/**
 * The user being converted: the server presets made for it, by backend and server, and its KoboldAI presets by name.
 * @type {{ handle: string, taken: Set<string>, keys: Map<string, string>, drafts: import('../src/settings-model/entity-draft.js').EntityDraft[], kobold: Map<string, string>, presets?: Map<string, Statement[]>, names?: Map<string, string>, former?: Awaited<ReturnType<typeof formerRecords>>, biasKeyOf?: (name: string) => string | undefined }}
 */
let made = { handle: '', taken: new Set(), keys: new Map(), drafts: [], kobold: new Map() };

/**
 * The preset of a backend's server, as an import of upstream's settings makes one: named "<backend> server" (a number
 * added when the name is taken), stating the backend and its server; one per backend and server.
 * @param {string} type
 * @param {string} url
 * @param {string} hint its key's
 * @returns {string} its key
 */
function serverPreset(type, url, hint) {
    const id = `${type}\u0000${url}`;
    const had = made.keys.get(id);
    if (had !== undefined) return had;
    let name = `${type} server`;
    for (let n = 2; made.taken.has(name); n++) name = `${type} server ${n}`;
    made.taken.add(name);
    const key = keyOf(made.handle, hint);
    made.keys.set(id, key);
    // The preset as the former settings read it, for the resolution through it, and as the settings are now.
    made.presets?.set(key, singles({ [TEXT_SOURCE]: type, [TEXT_URL]: url }));
    const picked = typeOfPickers('textgenerationwebui', undefined, type);
    const now = picked ? { [TYPE_NOW]: picked.type, ...(hasModes(picked.type) ? { [MODE_NOW]: picked.mode } : {}), [URL_NOW]: url } : {};
    const active = picked ? secrets.activeOf(secretKeyOf(picked.type, picked.mode, undefined), undefined) : undefined;
    if (active !== undefined) now[SECRET] = active;
    made.drafts.push(presetDraft(key, name, singles(now)));
    console.log(`  preset ${key}: "${name}", the server of ${type}`);
    return key;
}

/**
 * The backends' servers a place other than the user's stated: the one of the backend the place states is its server;
 * each other one a preset switched on at the place.
 * @param {Record<string, string>} urls by backend
 * @param {Record<string, unknown>} overrides the place's map
 * @param {string} label
 * @returns {Statement[]}
 */
function placeServers(urls, overrides, label) {
    const source = overrides[TEXT_SOURCE] ?? overrides['textgenerationwebui_settings.type'];
    /** @type {Statement[]} */
    const out = [];
    for (const [type, url] of Object.entries(urls)) {
        if (type === source) {
            out.push({ set: nameIs(TEXT_URL), aspect: VALUE, value: url });
            continue;
        }
        const key = serverPreset(type, url, `preset:server:${type}:${url}`);
        console.log(`  ${label}: the server of ${type}, a backend it doesn't state, is preset ${key}, switched on there`);
        out.push(switchStatement(key));
    }
    return out;
}

/**
 * The user's backends' servers as presets, one per backend; the statement switching on the backend in use's (the one
 * the user states, else the default) is returned.
 * @param {Record<string, string>} urls by backend
 * @param {Record<string, unknown>} overrides the user's map
 * @returns {Statement[]}
 */
function userServers(urls, overrides) {
    const source = overrides[TEXT_SOURCE] ?? overrides['textgenerationwebui_settings.type'] ?? oldDefault(TEXT_SOURCE);
    /** @type {Statement[]} */
    const out = [];
    for (const [type, url] of Object.entries(urls)) {
        const key = serverPreset(type, url, `preset:server:${type}`);
        if (type === source) {
            out.push(switchStatement(key));
            console.log(`  preset ${key} switched on at the user, the backend in use's`);
        }
    }
    return out;
}

/**
 * A list as the settings' names were when statement lists came: a statement of a setting removed before left out, and
 * one naming a setting by the page's path of it renamed to the setting.
 * @param {Statement[]} statements
 * @param {string} label
 * @returns {Statement[]}
 */
function listNow(statements, label) {
    /** @type {string[]} */
    const renamed = [];
    const out = statements.flatMap((statement) => {
        const name = singleOf(statement);
        if (name !== undefined && REMOVED_BEFORE.has(name)) {
            note(`statements of ${name}, a setting removed, left out`);
            return [];
        }
        const now = name === undefined || isSetting(name) ? undefined : settingAt(name);
        if (now === undefined) return [statement];
        renamed.push(`${name} -> ${now}`);
        return [{ ...statement, set: nameIs(now) }];
    });
    if (renamed.length) console.log(`  ${label}: renamed ${renamed.join(', ')}`);
    return out;
}

/**
 * A place's overrides map as statements: each value its setting's own statement, in the map's order, then each
 * `order/…` and `on/…` as statements of the settings it named, the most specific first. A place read only its most
 * specific `on/…` map for a setting, so each switch of a less specific one leaves out the settings a more specific one
 * names; the switches of one map keep its order, which is the order its presets are read in. The backends' servers go
 * to `servers`, whose statements follow the values; the greetings a tab showed go to `greetings`, by avatar. KoboldAI's
 * 'gui' choice is `KOBOLD_GUI` on; another choice switches on the KoboldAI preset of its name with `KOBOLD_GUI` off.
 * @param {Record<string, unknown>} overrides
 * @param {{ label?: string, servers?: (urls: Record<string, string>) => Statement[], greetings?: (avatar: string, value: unknown) => void }} [how]
 * @returns {Statement[]}
 */
function statementsOf(overrides, { label = 'a place', servers: serversOf = urls => placeServers(urls, overrides, label), greetings } = {}) {
    /** @type {Statement[]} */
    const values = [];
    /** @type {{ name: string, value: unknown }[]} */
    const orders = [];
    /** @type {{ name: string, value: unknown }[]} */
    const switches = [];
    /** @type {Record<string, string>} */
    const urls = {};
    /** @type {Statement[]} the KoboldAI preset chosen, switched on */
    const switched = [];
    /** @type {{ section: string, key: string }[]} the presets chosen before presets, switched on */
    const bundled = [];
    /** @type {Map<string, { selected: string[], excluded: string[], favorites?: string, groups?: string }>} each list's tag filters */
    const filters = new Map();
    for (const [field, value] of Object.entries(overrides)) {
        if (value === undefined) continue;
        const backend = OLD_TEXT_URL.exec(field)?.[1];
        const filter = OLD_TAG_FILTER.exec(field);
        const view = viewNow(field, value);
        if (field.startsWith(BUNDLE)) {
            const section = field.slice(BUNDLE.length);
            const key = bundlePreset(section, value, label);
            if (key !== undefined) bundled.push({ section, key });
        } else if (field.startsWith(ORDER_NAMES)) orders.push({ name: field.slice(ORDER_NAMES.length), value });
        else if (field.startsWith(ON)) switches.push({ name: field.slice(ON.length), value });
        else if (backend !== undefined) {
            if (typeof value === 'string' && value !== '') urls[backend] = value;
        } else if (field.startsWith(OLD_GREETING)) {
            if (greetings) greetings(field.slice(OLD_GREETING.length), value);
            else note(`${label}: a greeting shown, stated elsewhere than at a tab, left out`);
        } else if (KOBOLD_CHOICES.includes(field)) {
            if (field === 'preset_settings' && Object.hasOwn(overrides, 'kai_settings.preset_settings')) continue;
            if (value === 'gui') values.push({ set: nameIs(KOBOLD_GUI), aspect: VALUE, value: true });
            else if (typeof value === 'string' && value !== '') {
                const key = made.kobold.get(value);
                if (key === undefined) note(`the KoboldAI preset ${JSON.stringify(value)} was chosen, which is no preset: the choice left out (KoboldAI's own settings stated off)`);
                else switched.push(switchStatement(key));
                values.push({ set: nameIs(KOBOLD_GUI), aspect: VALUE, value: false });
            }
        } else if (field === LAST_EDITOR_BOOK) note(`${label}: the world the lorebook editor last opened, stated elsewhere than at the user, left out`);
        else if (RETIRED.includes(field)) note(`${field} held a section's choice, which presets switched on replace: left out`);
        else if (filter) {
            const [, list, tag, actionable] = filter;
            const name = TAG_FILTERS[/** @type {keyof typeof TAG_FILTERS} */ (list)];
            const kept = filters.get(name) ?? { selected: [], excluded: [] };
            filters.set(name, kept);
            const state = value === 'SELECTED' || value === 'EXCLUDED' ? value : undefined;
            if (state && tag !== undefined) kept[state === 'SELECTED' ? 'selected' : 'excluded'].push(tag);
            if (state && actionable !== undefined) kept[actionable === 'FAV' ? 'favorites' : 'groups'] = state;
        } else if (view !== undefined) {
            if (view !== null) values.push({ set: nameIs(view.name), aspect: VALUE, value: view.value });
        } else values.push({ set: nameIs(nameNow(field)), aspect: VALUE, value });
    }
    for (const [name, kept] of filters) {
        if (kept.selected.length || kept.excluded.length || kept.favorites || kept.groups) values.push({ set: nameIs(name), aspect: VALUE, value: kept });
    }
    if (Object.keys(urls).length) values.push(...serversOf(urls));
    const bySpecificity = (/** @type {{ name: string }} */ a, /** @type {{ name: string }} */ b) => rankOf(b.name) - rankOf(a.name);
    orders.sort(bySpecificity);
    switches.sort(bySpecificity);
    const settable = (/** @type {{ name: string }} */ { name }) => {
        if (/^connection\/text\/[^/]+\/(url)?$/.test(name)) note(`on/${name} switched one backend's settings: it now switches the one server setting, ${TEXT_URL}, too`);
        if (predicateOf(name) !== null) return true;
        note(`no setting's name begins with ${JSON.stringify(name)}: its order or switches left out`);
        return false;
    };
    /** @type {Statement[]} */
    const out = [...switched, ...values, ...orders.filter(settable).map(({ name, value }) => ({ set: /** @type {Predicate} */ (predicateOf(name)), aspect: ORDER, value }))];
    const kept = switches.filter(settable);
    kept.forEach(({ name, value }, i) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return;
        const closer = kept.slice(0, i).filter(other => rankOf(other.name) > rankOf(name)).map(other => /** @type {Predicate} */ (predicateOf(other.name)));
        const own = /** @type {Predicate} */ (predicateOf(name));
        const set = closer.length ? { and: [own, { not: closer.length === 1 ? closer[0] : { or: closer } }] } : own;
        for (const [id, on] of Object.entries(value)) if (typeof on === 'boolean') out.push({ set, aspect: onAspect(id), value: on });
    });
    // Last, below the presets switched on since: a section's choice is left out where the level switches one of its
    // presets on already.
    for (const { section, key } of bundled) {
        const chosen = out.some(statement => statement.value === true && statement.aspect.startsWith(SWITCH) && holdsSection(section, singlesOf({ statements: made.presets?.get(statement.aspect.slice(SWITCH.length)) ?? [] })));
        if (chosen) note(`${label}: a choice of ${section} made before presets left out, as the level switches one on since`);
        else out.push(switchStatement(key));
    }
    return listNow(out, label);
}

/**
 * The preset a choice made before presets (54a149325) chose: the preset of the section with the chosen record's name,
 * else one made of the record (`presetOfRecord`).
 * @param {string} section
 * @param {unknown} ref the chosen entity's id or key
 * @param {string} label
 * @returns {string | undefined} the preset's key
 */
function bundlePreset(section, ref, label) {
    const record = made.former?.chosen(section, ref);
    if (!record || !made.names || !made.presets) {
        note(`${label}: a choice of ${section} made before presets names nothing there: left out`);
        return undefined;
    }
    const found = presetOfRecord(record, { names: made.names, presets: made.presets, taken: made.taken, newKey: hint => keyOf(made.handle, hint), biasKeyOf: made.biasKeyOf });
    for (const warning of found.warnings) note(warning);
    if (found.draft) {
        made.drafts.push(found.draft);
        console.log(`  preset ${found.key}: "${found.name}", the ${record.section} chosen before presets`);
    }
    return found.key;
}

/**
 * The statements without those of one setting's value alone that the presets the statements switch on give already:
 * the former user map stated every value the page had, and as statements they would hide what another preset gives.
 * @param {Statement[]} statements
 * @param {Map<string, Statement[]>} presets each preset's statements, by key
 * @param {string} label
 * @returns {Statement[]}
 */
function withoutGiven(statements, presets, label) {
    const catalog = catalogOf(key => presets.get(key));
    const places = [{ level: 'user', statements: statements.filter(statement => singleOf(statement) === undefined) }];
    /** @type {string[]} */
    const dropped = [];
    const kept = statements.filter(statement => {
        const id = singleOf(statement);
        if (id === undefined) return true;
        const resolved = resolveField(places, id, catalog);
        const given = resolved.level === PRESET_LEVEL && JSON.stringify(resolved.value) === JSON.stringify(statement.value);
        if (given) dropped.push(id);
        return !given;
    });
    if (dropped.length) console.log(`  ${label}: ${dropped.length} value(s) a preset switched on gives left out: ${dropped.join(', ')}`);
    return kept;
}

/**
 * A place's own chat statements in the former shapes, as one list: a statement of one setting's value at
 * `setting:<name>`, an `on/…` or `order/…` map at `setting:on/<name>` or `setting:order/<name>`, and a list at
 * `setting:` (14c3ba8db, until a chat's lists moved to `stmt:settings`). One setting's values first, then the orders
 * and switches, then the list, as they were read. A map at a message replaced the one above it, so an id the map above
 * switches and this one doesn't is switched as it is by default: a level on, a preset off.
 * @param {Record<string, unknown>} own each `setting:` key the place itself states, without the prefix, to its value
 * @param {Map<string, unknown>} above the state above the place, by key; empty at the root
 * @param {string} label
 * @returns {Statement[]}
 */
function chatListOf(own, above, label) {
    const { '': list, ...rest } = own;
    const out = statementsOf(rest, { label });
    for (const [name, map] of Object.entries(rest)) {
        if (!name.startsWith(ON) || !map || typeof map !== 'object') continue;
        const was = above.get(`${CHAT_SETTING}${name}`);
        const set = predicateOf(name.slice(ON.length));
        if (set === null || !was || typeof was !== 'object') continue;
        for (const id of Object.keys(was)) {
            if (!Object.hasOwn(map, id)) out.push({ set, aspect: onAspect(id), value: !id.startsWith(`${PRESET_LEVEL}:`) });
        }
    }
    return [...out, ...(Array.isArray(list) ? listNow(list, label) : [])];
}

/**
 * The list a place is to hold before the changes since statement lists: the former format's, converted, behind the
 * list the app wrote since, which is newer.
 * @param {Statement[]} old
 * @param {Statement[]} since
 * @returns {Statement[]}
 */
const behind = (old, since) => changed(old, { put: since });

/**
 * Whether a statement says what the setting or switch is by default (as statement lists had it), as a save of the
 * whole page wrote for a setting whose value in the former format it didn't read.
 * @param {Statement} statement
 */
function sayingDefault(statement) {
    const name = singleOf(statement);
    if (name !== undefined) return JSON.stringify(statement.value) === JSON.stringify(oldDefault(name));
    if (statement.aspect.startsWith(SWITCH)) return statement.value === false;
    return statement.aspect.startsWith('on:') && statement.value === true;
}

/** @param {Statement} statement */
const subjectOf = statement => JSON.stringify([statement.set, statement.aspect]);

/**
 * The list the app wrote since, where the former data is recovered from history: a statement of a setting or switch
 * the former data states gives way to it where it says the default (the page couldn't read the former data, so a save
 * wrote what it had), and is kept where it says another value (made since).
 * @param {Statement[]} old the former data, converted
 * @param {Statement[]} since
 */
const sinceRecovered = (old, since) => {
    const subjects = new Set(old.map(subjectOf));
    return since.filter(statement => !(subjects.has(subjectOf(statement)) && sayingDefault(statement)));
};
/** `behind`, for data in the former format recovered from history. @param {Statement[]} old @param {Statement[]} since */
const recoveredBehind = (old, since) => behind(old, sinceRecovered(old, since));

// ---------------------------------------------------------------------------------------------------------------------
// History. A save by the app since statement lists deleted the user's and presets' `o:` fields and replaced a place's
// map with a list; their newest values in the former format are read from the store's history. The converter's own
// writes are stamped with its session (`CONVERTER_SESSION`): an entity whose former fields or list it wrote is
// converted, so its former values in history aren't read again.

/** @type {bigint | null} the converter's session's id in the store being converted, null before it wrote there */
let converterSession = null;

/**
 * A field's changes, newest first.
 * @param {any} lib
 * @param {bigint} entity
 * @param {string} field
 * @returns {Promise<{ id: bigint, kind: string, session: bigint | null }[]>}
 */
async function changesOf(lib, entity, field) {
    const out = [];
    /** @type {bigint | undefined} */
    let before;
    for (;;) {
        const page = await lib.store.worldQuery('history', { entity, field, ...(before === undefined ? {} : { before }), limit: PAGE });
        out.push(...page.changes);
        if (!page.more || !page.changes.length) return out;
        before = page.changes[page.changes.length - 1].id;
    }
}

/**
 * The fields an entity has had, now or in history.
 * @param {any} lib
 * @param {bigint} entity
 * @returns {Promise<(number | string)[]>}
 */
async function fieldsOf(lib, entity) {
    const out = [];
    /** @type {number | string | undefined} */
    let after;
    for (;;) {
        const page = await lib.store.worldQuery('historyFields', { entity, ...(after === undefined ? {} : { after }), limit: PAGE });
        out.push(...page.fields);
        if (!page.more || !page.fields.length) return out;
        after = page.fields[page.fields.length - 1];
    }
}

/** @param {{ session: bigint | null }[]} changes */
const byConverter = changes => converterSession !== null && changes.some(change => change.session === converterSession);

/**
 * The value a field held after a change.
 * @param {any} lib
 * @param {bigint} entity
 * @param {string} field
 * @param {bigint} id
 */
async function valueAfter(lib, entity, field, id) {
    const found = await lib.store.worldQuery('historyValue', { entity, field, id });
    return found === null ? undefined : found.json ? JSON.parse(found.value) : found.value;
}

/**
 * The `o:` fields an entity no longer has, each with its newest value in history (and its `b:` fields, by their whole
 * names); none where the converter wrote the entity's former fields or its list.
 * @param {any} lib
 * @param {any} entity
 * @param {string} listField where the entity's list is
 * @returns {Promise<Record<string, unknown>>}
 */
async function recoveredOFields(lib, entity, listField) {
    if (byConverter(await changesOf(lib, entity.id, listField))) return {};
    const now = new Set(entity.values.map((/** @type {{ field: unknown }} */ v) => v.field));
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const field of await fieldsOf(lib, entity.id)) {
        if (typeof field !== 'string' || !(field.startsWith(OVERRIDE) || field.startsWith(BUNDLE))) continue;
        const changes = await changesOf(lib, entity.id, field);
        if (byConverter(changes)) return {};
        if (now.has(field)) continue;
        const last = changes.find(change => change.kind !== 'delete');
        if (last) out[field.startsWith(BUNDLE) ? field : field.slice(OVERRIDE.length)] = await valueAfter(lib, entity.id, field, last.id);
    }
    return out;
}

/**
 * The newest map in the former format a place's field held, where it holds none now and the converter didn't write it.
 * @param {any} lib
 * @param {any} entity
 * @param {string} field
 * @returns {Promise<Record<string, unknown> | null>}
 */
async function recoveredMap(lib, entity, field) {
    const changes = await changesOf(lib, entity.id, field);
    if (byConverter(changes)) return null;
    for (const change of changes) {
        if (change.kind === 'delete') continue;
        const value = await valueAfter(lib, entity.id, field, change.id);
        if (isMap(value)) return mapOf(value);
    }
    return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// The changes since statement lists, applied to each list as converted: each takes a list and returns it as it is to
// be, the same array when it changes nothing.

/**
 * A list being changed: `kind` says what holds it; `user` is the user's list as converted from the former format and
 * `presets` each preset's, by key, for a change that resolves what a list doesn't state; `plain` the Plain template's
 * preset; `instructOn` and `alwaysName` what a chat's list above turned instruct mode and always-add-name to, when one
 * did.
 * @typedef {{ kind: 'user' | 'preset' | 'place' | 'chat', label: string, user: Statement[], presets: Map<string, Statement[]>, plain: { key: string, statements: Statement[] }, instructOn?: boolean, alwaysName?: boolean }} Where
 */

/** The settings removed since statement lists that no other change reads: their statements are left out. */
const REMOVED = new Set(['trim_spaces', 'collapse_newlines']);

/** Chat completion's copies of texts both modes now read, by their old setting: the setting now and upstream's default. */
const FOLDED = Object.fromEntries(Object.entries(FOLDED_CC_KEYS).map(([key, folded]) => [`chat/${key}`, folded]));
const PROMPTS = /** @type {string} */ (settingAtPage('oai_settings.prompts'));
/** What the prompt list held at `main` and `jailbreak` where nothing stated it, by the setting holding each now. */
const SHIPPED_TEXTS = foldedPrompts([{ identifier: 'main', content: 'Write {{char}}\'s next reply in a fictional chat between {{group}} and {{user}}.' }, { identifier: 'jailbreak', content: '' }]).texts;

/**
 * A list with its own statement of a setting replaced by one of the value given, first.
 * @param {Statement[]} list
 * @param {string} name
 * @param {unknown} value
 */
const stating = (list, name, value) => [{ set: nameIs(name), aspect: VALUE, value }, ...list.filter(statement => singleOf(statement) !== name)];

/**
 * The value of one setting a list states for itself alone (no condition), or undefined.
 * @param {Statement[]} list
 * @param {string} name
 */
const ownValue = (list, name) => list.find(statement => singleOf(statement) === name)?.value;

/**
 * Whether a list states chat completion's copies of the texts both modes read, or a prompt list whose `main` or
 * `jailbreak` isn't a marker.
 * @param {Statement[]} list
 */
const touchesFolded = list => list.some(statement => {
    const name = singleOf(statement);
    return name !== undefined && (Object.hasOwn(FOLDED, name) || (name === PROMPTS && Object.keys(foldedPrompts(statement.value).texts).length > 0));
});

/**
 * A preset's list with chat completion's copies of the texts both modes read stated as those settings where they
 * aren't upstream's defaults (and the preset doesn't state the setting already), and its prompt list's `main` and
 * `jailbreak` made markers.
 * @param {Statement[]} list
 * @returns {Statement[]}
 */
function foldedPreset(list) {
    let out = list;
    for (const statement of list) {
        const name = singleOf(statement);
        if (name === undefined) continue;
        if (Object.hasOwn(FOLDED, name)) {
            out = out.filter(s => s !== statement);
            const { setting, shipped } = FOLDED[name];
            if (statement.value !== shipped && typeof statement.value === 'string' && ownValue(list, setting) === undefined) out = [{ set: nameIs(setting), aspect: VALUE, value: statement.value }, ...out];
        } else if (name === PROMPTS) {
            const folded = foldedPrompts(statement.value);
            if (!Object.keys(folded.texts).length) continue;
            out = out.map(s => (s === statement ? { ...s, value: folded.prompts } : s));
            for (const [setting, text] of Object.entries(folded.changed)) if (ownValue(list, setting) === undefined) out = [{ set: nameIs(setting), aspect: VALUE, value: text }, ...out];
        }
    }
    return out;
}

const ENABLED = 'instruct/enabled';
const SWITCH = 'on:preset:';
const ALWAYS_NAME = 'context/always_force_name2';
const NAME_REPLY = /** @type {string} */ (settingAtPage('power_user.instruct.name_reply'));
const INSTRUCT_FIELDS = Object.keys(SETTINGS).filter(name => name.startsWith('instruct/'));
const SAME = 'instruct/system_same_as_user';
const SYSTEM = ['instruct/system_sequence', 'instruct/system_suffix'];
/** The sequences that stood in for another: '' was the other one, null nothing; now not stated is the other one. */
const STANDING_IN = Object.fromEntries(Object.entries(DERIVED_SEQUENCES).filter(([key]) => !key.startsWith('system_')).map(([key, from]) => [`instruct/${key}`, `instruct/${from}`]));
/**
 * The instruct settings' defaults before they were the Plain template's and before a sequence standing in for another
 * was that one unless stated; `skip_examples` had none, read as false.
 */
const OLD_DEFAULTS = Object.freeze({
    [ENABLED]: false, [SAME]: false, 'instruct/wrap': true, 'instruct/input_sequence': '### Instruction:', 'instruct/output_sequence': '### Response:',
    'instruct/input_suffix': '', 'instruct/output_suffix': '', 'instruct/system_sequence': '', 'instruct/system_suffix': '', 'instruct/names_behavior': 'force',
    'instruct/skip_examples': false, ...Object.fromEntries(Object.keys(STANDING_IN).map(name => [name, ''])),
});
/**
 * A setting's default as statement lists had it, in upstream's form as they held it.
 * @param {string} name
 * @returns {unknown}
 */
const oldDefault = name => (Object.hasOwn(OLD_DEFAULTS, name) ? OLD_DEFAULTS[name] : Object.hasOwn(GONE, name) ? GONE[name].default : valueBefore(name, schemaOf(name)?.default));

/**
 * A list's instruct statements read as the derived sequences are: the system's not stated where it was the user's, a
 * standing-in sequence of '' not stated, one of null stated empty.
 * @param {Statement[]} list
 * @returns {Statement[]}
 */
function derivedSequences(list) {
    const same = ownValue(list, SAME) === true;
    const out = list
        .filter(statement => singleOf(statement) !== SAME && !(same && SYSTEM.includes(/** @type {string} */ (singleOf(statement)))))
        .filter(statement => !(Object.hasOwn(STANDING_IN, /** @type {string} */ (singleOf(statement))) && statement.value === ''))
        .map(statement => (Object.hasOwn(STANDING_IN, /** @type {string} */ (singleOf(statement))) && statement.value === null ? { ...statement, value: '' } : statement));
    return out.length === list.length && out.every((statement, i) => statement === list[i]) ? list : out;
}
/**
 * The catalog the former format resolved with: the presets as converted, the defaults as statement lists had them.
 * @param {Map<string, Statement[]>} presets
 */
const oldCatalog = presets => ({
    schemaOf: (/** @type {string} */ name) => (Object.hasOwn(OLD_DEFAULTS, name) || Object.hasOwn(GONE, name) ? { ...schemaOf(name), default: oldDefault(name), defaultFrom: undefined } : schemaOf(name)),
    preset: (/** @type {string} */ key) => presets.get(key),
});
/** @param {Statement[]} list */
const singlesIn = list => Object.fromEntries(list.map(statement => [singleOf(statement), true]).filter(([name]) => name !== undefined));
/** Whether a preset is an instruct template: it holds instruct settings and nothing else. */
const isTemplate = (/** @type {Statement[]} */ list) => {
    const names = Object.keys(singlesIn(list));
    return names.length > 0 && names.every(name => name.startsWith('instruct/'));
};
/** @param {Where} where */
const userResolved = (where, /** @type {string} */ name) => resolveField([{ level: 'user', statements: where.user }], name, oldCatalog(where.presets)).value;
/**
 * The Plain template's values, each derived sequence resolved; with always-add-name off, the reply not named, as
 * upstream's `Name: text` lines named it only with always-add-name on (outside groups).
 * @param {Where} where
 * @param {unknown} alwaysName
 */
const plainValues = (where, alwaysName) => {
    const userPlace = [{ level: 'user', statements: [switchStatement(where.plain.key)] }];
    const catalog = catalogOf(key => (key === where.plain.key ? where.plain.statements : undefined));
    const values = Object.fromEntries(INSTRUCT_FIELDS.map(name => [name, resolveField(userPlace, name, catalog).value]));
    if (alwaysName === false) values[NAME_REPLY] = false;
    return values;
};
/**
 * The instruct template's values the user's place generated with: with instruct mode off, the Plain template's.
 * @param {Where} where
 * @param {boolean} [on] read as on whatever the user's place states
 * @param {unknown} [alwaysName] always-add-name as read where instruct mode is off; the user's place's by default
 */
function oldInstruct(where, on, alwaysName = userResolved(where, ALWAYS_NAME)) {
    if (!(on ?? userResolved(where, ENABLED) === true)) return plainValues(where, alwaysName);
    const userPlace = [{ level: 'user', statements: where.user }];
    const catalog = oldCatalog(where.presets);
    /** @type {Record<string, any>} */
    const values = Object.fromEntries(INSTRUCT_FIELDS.map(name => [name, resolveField(userPlace, name, catalog).value]));
    if (resolveField(userPlace, SAME, catalog).value === true) for (const name of SYSTEM) values[name] = values[name.replace('system_', 'input_')];
    for (const [name, from] of Object.entries(STANDING_IN)) values[name] = values[name] === null ? '' : values[name] || values[from];
    return values;
}
/**
 * A preset as the instruct change leaves it: instruct mode off is the Plain template switched on, on states nothing;
 * a template states the old defaults it relied on where they changed.
 * @param {Statement[]} list
 * @param {Where} where
 */
function instructPreset(list, where) {
    let out = derivedSequences(list.filter(statement => singleOf(statement) !== ENABLED));
    if (ownValue(list, ENABLED) === false) out = [switchStatement(where.plain.key), ...out];
    if (isTemplate(list)) {
        const same = ownValue(list, SAME) === true;
        for (const [name, value] of Object.entries(OLD_DEFAULTS)) {
            if (name === ENABLED || name === SAME || Object.hasOwn(STANDING_IN, name) || (same && SYSTEM.includes(name))) continue;
            if (ownValue(out, name) !== undefined || JSON.stringify(schemaOf(name)?.default) === JSON.stringify(value)) continue;
            out = [...out, { set: nameIs(name), aspect: VALUE, value }];
        }
    }
    return out.length === list.length && out.every((statement, i) => statement === list[i]) ? list : out;
}
/**
 * The own value of a setting a place states, or else the one a preset it switches on states.
 * @param {Statement[]} list
 * @param {Where} where
 * @param {string} name
 */
const placeValue = (list, where, name) => ownValue(list, name) ?? list
    .filter(statement => statement.set === true && statement.value === true && statement.aspect.startsWith(SWITCH))
    .map(statement => ownValue(where.presets.get(statement.aspect.slice(SWITCH.length)) ?? [], name))
    .find(value => value !== undefined);

/** @type {((list: Statement[], where: Where) => Statement[])[]} */
const CHANGES = [
    // Removed settings.
    (list) => {
        const out = list.filter(statement => !REMOVED.has(/** @type {string} */ (singleOf(statement))));
        if (out.length !== list.length) note('statements of trim_spaces or collapse_newlines left out');
        return out.length === list.length ? list : out;
    },
    // Chat completion's new chat, new example chat and Claude prefill texts, and its main and post-history prompts, are
    // the chat start, example separator, Start Reply With and system prompt settings text completion reads: a preset's
    // become those where they aren't upstream's defaults; the user's place states what the mode the user generates
    // with read before wherever the settings would now resolve otherwise (a preset's chat completion text switched on
    // before a template); where that is chat completion, any other place's own become those, elsewhere they are left
    // out. The prompt lists' `main` and `jailbreak` are markers.
    (list, where) => {
        const touches = touchesFolded(list);
        if (where.kind === 'preset') {
            const out = touches ? foldedPreset(list) : list;
            if (out !== list) note('presets: chat completion texts stated as the settings both modes read');
            return out;
        }
        const before = catalogOf(key => where.presets.get(key));
        const userPlace = [{ level: 'user', statements: where.user }];
        const chat = resolveField(userPlace, API, before).value === 'openai';
        if (!touches && (where.kind !== 'user' || ![...where.presets.values()].some(touchesFolded))) return list;
        let out = list;
        if (where.kind === 'user') {
            const old = (/** @type {string} */ name) => resolveField(userPlace, name, before).value;
            const oldTexts = chat ? { ...SHIPPED_TEXTS, ...foldedPrompts(old(PROMPTS)).texts } : {};
            /** @type {Record<string, unknown>} */
            const wanted = chat ? { ...oldTexts } : Object.fromEntries([...Object.keys(SHIPPED_TEXTS), ...Object.values(FOLDED).map(({ setting }) => setting)].map(setting => [setting, old(setting)]));
            for (const [name, { setting, shipped }] of chat ? Object.entries(FOLDED) : []) {
                const value = old(name) ?? shipped;
                if (setting !== 'user_prompt_bias') wanted[setting] = value;
                else if (value !== '' && old(CHAT_SOURCE) === 'claude') {
                    const bias = old(setting);
                    if (typeof bias === 'string' && bias !== '' && bias !== value) note('user: Claude prefill left out, Start Reply With already starting the reply');
                    else wanted[setting] = value;
                }
            }
            out = out.filter(statement => !Object.hasOwn(FOLDED, /** @type {string} */ (singleOf(statement))));
            const prompts = ownValue(out, PROMPTS);
            if (prompts !== undefined) out = stating(out, PROMPTS, foldedPrompts(prompts).prompts);
            const presetsNow = new Map([...where.presets].map(([key, statements]) => [key, foldedPreset(statements)]));
            const after = catalogOf(key => presetsNow.get(key));
            for (const [setting, value] of Object.entries(wanted)) {
                if (JSON.stringify(resolveField([{ level: 'user', statements: out }], setting, after).value) === JSON.stringify(value)) continue;
                out = stating(out, setting, value);
                note(`user: ${setting} stated as ${chat ? 'chat' : 'text'} completion read it`);
            }
            if (Object.keys(oldTexts).length && resolveField([{ level: 'user', statements: out }], 'sysprompt/enabled', after).value !== true) {
                out = stating(out, 'sysprompt/enabled', true);
                note('user: the system prompt switched on, as chat completion sent it');
            }
            return JSON.stringify(out) === JSON.stringify(list) ? list : out;
        }
        for (const statement of list) {
            const name = singleOf(statement);
            if (name === undefined) continue;
            if (Object.hasOwn(FOLDED, name)) {
                out = out.filter(s => s !== statement);
                if (chat && typeof statement.value === 'string') out = stating(out, FOLDED[name].setting, statement.value);
                note(`${where.kind}: ${name} ${chat ? 'stated as the setting both modes read' : 'left out'}`);
            } else if (name === PROMPTS) {
                const folded = foldedPrompts(statement.value);
                if (!Object.keys(folded.texts).length) continue;
                out = stating(out, PROMPTS, folded.prompts);
                if (chat) for (const [setting, text] of Object.entries(folded.texts)) out = stating(out, setting, text);
                note(`${where.kind}: chat completion's main and post-history prompts ${chat ? 'stated as the system prompt' : 'made markers'}`);
            }
        }
        return out;
    },
    // Instruct mode is gone, its defaults the Plain template's: with it off, upstream's `Name: text` lines. Where it
    // was off, a preset (a connection profile's) switches the Plain template on and the user's place does in place of
    // its instruct template, its own instruct values (which were in no use) left out, and a place's own are left out or
    // replaced by the Plain template's where it turned it off; where it was on, the place states the values it read
    // where they would resolve otherwise (the defaults changed). A template states the old defaults it relied on.
    // Always-add-name off, where instruct mode was off, is the template's `name_reply` off: there the reply's line was
    // named only with it on; with instruct mode on it had no effect.
    (list, where) => {
        if (where.kind === 'preset') {
            const out = instructPreset(list, where);
            if (out !== list) note('presets: instruct mode read as the Plain template, or the old defaults stated');
            return out;
        }
        const instructOwn = (/** @type {Statement} */ statement) => INSTRUCT_FIELDS.includes(/** @type {string} */ (singleOf(statement)));
        if (where.kind === 'user') {
            const userOn = userResolved(where, ENABLED) === true;
            const wanted = oldInstruct(where);
            let out = derivedSequences(list.filter(statement => singleOf(statement) !== ENABLED));
            if (!userOn) {
                // The Plain template is switched on where the first template was.
                const switchesTemplate = (/** @type {Statement} */ statement) => statement.set === true && statement.value === true && statement.aspect.startsWith(SWITCH)
                    && isTemplate(where.presets.get(statement.aspect.slice(SWITCH.length)) ?? []);
                const at = out.filter(statement => !instructOwn(statement)).findIndex(switchesTemplate);
                out = out.filter(statement => !instructOwn(statement) && !switchesTemplate(statement));
                out.splice(Math.max(at, 0), 0, switchStatement(where.plain.key));
                note('user: instruct mode off read as the Plain template');
            }
            const presetsNow = new Map([...where.presets].map(([key, statements]) => [key, instructPreset(statements, where)]));
            presetsNow.set(where.plain.key, where.plain.statements);
            const after = catalogOf(key => presetsNow.get(key));
            for (const name of INSTRUCT_FIELDS) {
                if (wanted[name] === undefined) continue;
                if (JSON.stringify(resolveField([{ level: 'user', statements: out }], name, after).value) === JSON.stringify(wanted[name])) continue;
                out = stating(out, name, wanted[name]);
                note(`user: ${name} stated as instruct mode ${userOn ? 'on' : 'off'} read it`);
            }
            return JSON.stringify(out) === JSON.stringify(list) ? list : out;
        }
        const own = ownValue(list, ENABLED);
        const on = own ?? where.instructOn ?? userResolved(where, ENABLED) === true;
        const alwaysAbove = where.alwaysName ?? userResolved(where, ALWAYS_NAME);
        const alwaysName = placeValue(list, where, ALWAYS_NAME) ?? alwaysAbove;
        // Where instruct mode stays off, a place's own always-add-name states the reply named or not where it differs.
        const naming = (/** @type {Statement[]} */ out) => {
            if (on || own === false || ownValue(list, ALWAYS_NAME) === undefined || (alwaysName === false) === (alwaysAbove === false)) return out;
            note(`${where.kind}: always-add-name, instruct mode off, stated as the reply named or not`);
            return stating(out, NAME_REPLY, alwaysName !== false);
        };
        if (own === undefined && on) {
            // Where the list made the system's sequences the user's, it states the user's, as a list above may state them.
            let out = derivedSequences(list);
            if (ownValue(list, SAME) === true) {
                const read = oldInstruct(where, true);
                for (const name of SYSTEM) out = [...out, { set: nameIs(name), aspect: VALUE, value: ownValue(list, name.replace('system_', 'input_')) ?? read[name.replace('system_', 'input_')] }];
            }
            if (out !== list) note(`${where.kind}: instruct sequences standing in for others read as derived`);
            return out;
        }
        if (own === undefined && !list.some(statement => instructOwn(statement) || singleOf(statement) === SAME)) return naming(list);
        let out = derivedSequences(list.filter(statement => singleOf(statement) !== ENABLED));
        if (own === true) {
            const read = oldInstruct(where, true);
            for (const name of INSTRUCT_FIELDS) if (ownValue(out, name) === undefined && read[name] !== undefined) out = [...out, { set: nameIs(name), aspect: VALUE, value: read[name] }];
            note(`${where.kind}: instruct mode on stated as the template's values it read`);
        } else {
            out = out.filter(statement => !instructOwn(statement));
            if (own === false) out = [...out, ...Object.entries(plainValues(where, alwaysName)).filter(([, value]) => value !== undefined).map(([name, value]) => ({ set: nameIs(name), aspect: VALUE, value }))];
            note(`${where.kind}: ${own === false ? 'instruct mode off stated as the Plain template' : 'instruct values in no use (instruct mode off) left out'}`);
        }
        return naming(out);
    },
    // Always-add-name is gone (read above as `name_reply`).
    (list) => {
        const out = list.filter(statement => singleOf(statement) !== ALWAYS_NAME);
        if (out.length !== list.length) note('statements of context/always_force_name2 left out');
        return out.length === list.length ? list : out;
    },
    // The proxy password is a secret of its own (`PROXY_KEY`), labeled with the proxy's URL: the place states its id
    // as the connection's secret.
    (list, where) => {
        const password = list.find(statement => PASSWORDS.includes(/** @type {string} */ (singleOf(statement))));
        if (!password) return list;
        let out = list.filter(statement => !PASSWORDS.includes(/** @type {string} */ (singleOf(statement))));
        if (typeof password.value === 'string' && password.value !== '') {
            const url = ownValue(list, PROXY_URL) ?? (where.kind === 'preset' ? undefined : userResolved(where, PROXY_URL));
            out = stating(out, SECRET, secrets.proxy(password.value, typeof url === 'string' ? url : ''));
            note(`${where.kind}: the proxy password stated as a secret of its own`);
        } else note(`${where.kind}: an empty proxy password left out`);
        return out;
    },
    // A connection is its type, mode, URL, model, secret and the type's options (f318ddff6): see `connectionNow`.
    (list, where) => connectionNow(list, where),
    // A sampler preset's connection is a connection preset of its own: a list switching the sampler preset on
    // switches that one on right after it.
    (list) => withConnectionSwitches(list),
    // A choice of a logit bias list is the switch of its preset (337ba42b0).
    (list, where) => biasSwitched(list, where.label),
    // The values held in upstream's forms are the app's (setting-values.mjs).
    (list, where) => valuesNow(list, where.label),
];

/** The proxy password's names: statement lists' and the page's. */
const PASSWORDS = ['connection/proxy/password', 'oai_settings.proxy_password'];
const PROXY_KEY = SECRET_KEYS.PROXY ?? 'api_key_proxy';

/** @type {Map<string, string>} each sampler preset whose connection moved to a connection preset: that preset's key */
let connectionPresets = new Map();

/**
 * A list switching on a sampler preset whose connection moved switches that connection preset on right after it, so
 * what resolves is unchanged.
 * @param {Statement[]} list
 * @returns {Statement[]}
 */
function withConnectionSwitches(list) {
    if (!connectionPresets.size) return list;
    let more = false;
    const out = list.flatMap((statement, i) => {
        const key = statement.set === true && statement.value === true && statement.aspect.startsWith(SWITCH) ? connectionPresets.get(statement.aspect.slice(SWITCH.length)) : undefined;
        if (key === undefined || list[i + 1]?.aspect === `${SWITCH}${key}`) return [statement];
        more = true;
        return [statement, switchStatement(key)];
    });
    if (more) note('a list switching a sampler preset on: its connection preset switched on after it');
    return more ? out : list;
}

/**
 * A list with each choice of a logit bias list the switch of its preset (`withBiasSwitches`).
 * @param {Statement[]} list
 * @param {string} label
 */
const biasSwitched = (list, label) => withBiasSwitches(list, made.biasKeyOf ?? (() => undefined), name => note(`${label}: a choice of the logit bias list ${JSON.stringify(name)}, which is no list, left out`));

/**
 * A list with its values held in upstream's forms in the app's.
 * @param {Statement[]} list
 * @param {string} label
 * @returns {Statement[]}
 */
const valuesNow = (list, label) => /** @type {Statement[]} */ (withValuesNow(list, line => note(`${label.split(' ')[0]}: ${line.split(':')[0]} in the app's form`)));

/**
 * A list the app wrote since, with the changes since that apply to it.
 * @param {unknown} stored
 * @param {string} label
 */
const sweptList = (stored, label) => (Array.isArray(stored) ? valuesNow(biasSwitched(withConnectionSwitches(stored), label), label) : stored);

/** The sections of sampler presets. */
const SAMPLER_SECTIONS = Object.freeze(['preset.openai', 'preset.textgenerationwebui', 'preset.novel', 'preset.kobold']);

/**
 * Moves the connection a sampler preset states to a connection preset of its own: one per set of connection
 * statements, named after the first sampler preset stating it, " (Connection)" after (a number added when taken).
 * Connection profiles, which hold no sampler section, keep theirs.
 * @param {any[]} entities the presets
 * @param {Map<string, Statement[]>} lists the converted presets' lists, by key, changed here
 */
function connectionPresetsOf(entities, lists) {
    /** @type {Map<string, string>} each set of connection statements: its preset's key */
    const byConnection = new Map();
    for (const entity of entities) {
        const list = lists.get(entity.key);
        if (!list || !SAMPLER_SECTIONS.some(section => holdsSection(section, singlesOf({ statements: list })))) continue;
        const connection = list.filter(statement => singleOf(statement)?.startsWith('connection/'));
        if (!connection.length) continue;
        const id = JSON.stringify([...connection].sort((a, b) => String(singleOf(a)).localeCompare(String(singleOf(b)))));
        let key = byConnection.get(id);
        if (key === undefined) {
            const base = `${valueAt(entity, 'name') ?? entity.key} (Connection)`;
            let name = base;
            for (let n = 2; made.taken.has(name); n++) name = `${base} ${n}`;
            made.taken.add(name);
            key = keyOf(made.handle, `preset:connection:${entity.key}`);
            byConnection.set(id, key);
            made.drafts.push(presetDraft(key, name, connection));
            console.log(`  preset ${key}: "${name}", the connection of sampler preset ${entity.key}`);
        }
        lists.set(entity.key, list.filter(statement => !connection.includes(statement)));
        connectionPresets.set(entity.key, key);
        note('sampler presets: their connection moved to a connection preset');
    }
}

/** The secrets key a type's key is kept under (the importer's `secretKeyOf`). */
const SECRET_KEY_OF_TYPE = Object.freeze({ openai_compatible: 'api_key_custom', kobold: 'api_key_koboldcpp', google_ai_studio: 'api_key_makersuite', text_generation_webui: 'api_key_ooba' });
/**
 * @param {string} type
 * @param {string | undefined} mode
 * @param {unknown} vertexAuth Vertex AI's auth mode
 */
function secretKeyOf(type, mode, vertexAuth) {
    if (type === 'vertexai' && vertexAuth === 'full') return 'vertexai_service_account_json';
    if (type === 'openai_compatible' && mode === 'text') return 'api_key_generic';
    return SECRET_KEY_OF_TYPE[type] ?? `api_key_${type}`;
}

/** @param {unknown} name */
const isOldConnection = name => typeof name === 'string' && Object.hasOwn(OLD_CONNECTION, name) && !PASSWORDS.includes(name);
/** The former names of a type's addresses, and of its models. */
const ADDRESSES = Object.freeze([PROXY_URL, TEXT_URL, KOBOLD_URL, 'connection/chat/custom/url', 'connection/chat/azure_openai/base_url']);
const isOldModel = (/** @type {string} */ name) => /^connection\/(chat|text)\/[^/]+\/model$/.test(name) || name === 'connection/novel/model';

/**
 * An option's name now: `connection/<chat|text>/<type>/<option>` is `connection/<type>/<option>` (`custom` is
 * `openai_compatible`), the chat and text copies of an option one setting.
 * @param {string} old
 * @returns {string | undefined}
 */
function optionNow(old) {
    if (old === 'connection/chat/prompt_post_processing') return 'connection/prompt_post_processing';
    if (/^connection\/(chat|text)\/bypass_status_check$/.test(old)) return 'connection/bypass_status_check';
    if (old.startsWith('connection/horde/')) return old;
    const found = /^connection\/(?:chat|text)\/([^/]+)\/(.+)$/.exec(old);
    if (!found || found[2] === 'model' || found[2] === 'url' || found[2] === 'base_url') return undefined;
    const now = `connection/${found[1] === 'custom' ? 'openai_compatible' : found[1]}/${found[2]}`;
    return schemaOf(now) !== undefined ? now : undefined;
}

/** A former connection setting's name now, for a predicate naming it. @param {string} old */
const connectionNameNow = old => optionNow(old) ?? ([API, CHAT_SOURCE, TEXT_SOURCE].includes(old) ? TYPE_NOW : ADDRESSES.includes(old) ? URL_NOW : isOldModel(old) ? MODEL_NOW : old);

/**
 * A predicate with the former connection settings it names named as now.
 * @param {any} predicate
 * @returns {any}
 */
function predicateNow(predicate) {
    if (!predicate || typeof predicate !== 'object') return predicate;
    if (predicate.key === 'name' && isOldConnection(predicate.equals)) return nameIs(connectionNameNow(predicate.equals));
    if (Array.isArray(predicate.or)) {
        const items = predicate.or.map(predicateNow);
        return { ...predicate, or: items.filter((/** @type {any} */ item, /** @type {number} */ i) => items.findIndex((/** @type {any} */ other) => JSON.stringify(other) === JSON.stringify(item)) === i) };
    }
    if (Array.isArray(predicate.and)) return { ...predicate, and: predicate.and.map(predicateNow) };
    if (predicate.not) return { ...predicate, not: predicateNow(predicate.not) };
    return predicate;
}

/**
 * The type and mode the former API, chat completion source and text completion type pick (a source or type not stated
 * is its default), with the former names of the type's address and model in that mode.
 * @param {unknown} api
 * @param {unknown} source
 * @param {unknown} textType
 * @returns {{ type: string, mode: 'chat' | 'text', url?: string, model?: string } | undefined}
 */
function pickedOf(api, source, textType) {
    if (api === undefined) return undefined;
    const picked = typeOfPickers(api, source ?? oldDefault(CHAT_SOURCE), textType ?? oldDefault(TEXT_SOURCE));
    if (!picked) return undefined;
    const known = /** @type {Record<string, any>} */ (CONNECTION_TYPES)[picked.type];
    const model = (/** @type {string} */ name) => (Object.hasOwn(OLD_CONNECTION, name) ? name : undefined);
    if (picked.type === 'novel') return { ...picked, model: 'connection/novel/model' };
    if (known.api) return picked;
    if (known.kobold) return { ...picked, url: api === 'kobold' ? KOBOLD_URL : TEXT_URL };
    if (picked.mode === 'chat') {
        const url = known.chat === 'custom' ? 'connection/chat/custom/url' : known.chat === 'azure_openai' ? 'connection/chat/azure_openai/base_url' : PROXY_URL;
        return { ...picked, url, model: model(`connection/chat/${known.chat}/model`) };
    }
    return { ...picked, url: TEXT_URL, model: model(`connection/text/${known.text}/model`) };
}

/**
 * A list's former connection settings as a connection now. A level stating the API, chat completion source or text
 * completion type states the type (and the mode, where the type has two and it differs from what resolves otherwise)
 * the three resolve to there; its URL and model are the type's in that mode (a model the type's default is none, ''),
 * stated there too, but in a preset, which states them where it states them itself;
 * another type's address or model is left out. An option is its setting now, the copy of the mode in use where a list
 * states both. Where the type needs a key and the connection chooses none of that key's secrets, the level stating the
 * type states the secret upstream marked active under it, which the connection sent before.
 * @param {Statement[]} list
 * @param {Where} where
 * @returns {Statement[]}
 */
function connectionNow(list, where) {
    const own = list.filter(statement => isOldConnection(singleOf(statement)));
    const named = list.filter(statement => singleOf(statement) === undefined && JSON.stringify(statement.set).includes('"connection/'));
    if (!own.length && !named.length) return list;
    const preset = where.kind === 'preset';
    const stated = (/** @type {string} */ name) => ownValue(list, name);
    const read = (/** @type {string} */ name) => (preset ? stated(name) : where.kind === 'user' ? userResolved(where, name) : placeValue(list, where, name) ?? userResolved(where, name));
    let api = read(API);
    if (preset && api === undefined) api = stated(CHAT_SOURCE) !== undefined ? 'openai' : stated(TEXT_SOURCE) !== undefined ? 'textgenerationwebui' : undefined;
    const picked = pickedOf(api, read(CHAT_SOURCE), read(TEXT_SOURCE));
    const typeStated = [API, CHAT_SOURCE, TEXT_SOURCE].some(name => stated(name) !== undefined);
    /** @type {[string, unknown][]} */
    const now = [];
    const drop = (/** @type {string} */ name, /** @type {string} */ why) => {
        note(`${where.kind}: ${name} left out, ${why}`);
        console.log(`  ${where.label}: ${name} ${JSON.stringify(ownValue(list, name) ?? null)} left out, ${why}`);
    };
    if (typeStated) {
        if (!picked) drop('the API and source', `naming no connection type (${JSON.stringify([api, read(CHAT_SOURCE), read(TEXT_SOURCE)])})`);
        else {
            now.push([TYPE_NOW, picked.type]);
            const above = preset ? undefined : where.kind === 'user' ? 'chat' : userMode(where);
            if (hasModes(picked.type) && picked.mode !== above) now.push([MODE_NOW, picked.mode]);
        }
    }
    const addresses = own.filter(statement => ADDRESSES.includes(/** @type {string} */ (singleOf(statement))));
    const models = own.filter(statement => isOldModel(/** @type {string} */ (singleOf(statement))));
    const kobold = (/** @type {unknown} */ url) => (typeof url === 'string' ? url.replace(/\/+$/, '').replace(/\/api$/, '') : url);
    const modelNow = (/** @type {string} */ name, /** @type {unknown} */ value) => (value === undefined || JSON.stringify(value) === JSON.stringify(oldDefault(name)) ? '' : value);
    if (picked) {
        if (picked.url && ((typeStated && !preset) || stated(picked.url) !== undefined)) {
            const url = read(picked.url) ?? '';
            now.push([URL_NOW, picked.url === KOBOLD_URL ? kobold(url) : url]);
        }
        if (picked.model && ((typeStated && !preset) || stated(picked.model) !== undefined)) now.push([MODEL_NOW, modelNow(picked.model, read(picked.model))]);
        for (const statement of [...addresses, ...models]) {
            const name = /** @type {string} */ (singleOf(statement));
            if (name !== picked.url && name !== picked.model) drop(name, `another type's than ${picked.type}'s`);
        }
    } else {
        // No type here: a list stating one address or one model states it as the connection's.
        if (addresses.length === 1) now.push([URL_NOW, singleOf(addresses[0]) === KOBOLD_URL ? kobold(addresses[0].value) : addresses[0].value]);
        else for (const statement of addresses) drop(/** @type {string} */ (singleOf(statement)), 'one of several addresses for no type');
        if (models.length === 1) now.push([MODEL_NOW, modelNow(/** @type {string} */ (singleOf(models[0])), models[0].value)]);
        else for (const statement of models) drop(/** @type {string} */ (singleOf(statement)), 'one of several models for no type');
    }
    /** @type {Map<string, Statement>} each option's statement now, by its name now */
    const options = new Map();
    for (const statement of own) {
        const name = /** @type {string} */ (singleOf(statement));
        if ([API, CHAT_SOURCE, TEXT_SOURCE].includes(name) || ADDRESSES.includes(name) || isOldModel(name)) continue;
        const option = optionNow(name);
        if (option === undefined) {
            drop(name, 'no connection setting now');
            continue;
        }
        const mode = name.startsWith('connection/text/') ? 'text' : 'chat';
        if (!options.has(option) || mode === (picked?.mode ?? 'chat')) options.set(option, { set: nameIs(option), aspect: VALUE, value: statement.value });
    }
    let out = list.filter(statement => !isOldConnection(singleOf(statement))).map(statement => (named.includes(statement) ? { ...statement, set: predicateNow(statement.set) } : statement));
    for (const [option, statement] of options) out = [statement, ...out.filter(s => singleOf(s) !== option)];
    for (const [name, value] of now.reverse()) out = stating(out, name, value);
    if (typeStated && picked) {
        const proxied = picked.url === PROXY_URL && typeof read(PROXY_URL) === 'string' && read(PROXY_URL) !== '';
        const chosen = ownValue(out, SECRET) ?? read(SECRET);
        const active = proxied ? undefined : secrets.activeOf(secretKeyOf(picked.type, picked.mode, read('connection/chat/vertexai/auth_mode')), chosen);
        if (active !== undefined) {
            out = stating(out, SECRET, active);
            note(active ? `${where.kind}: the secret upstream marked active under the type's key stated, which the connection sent` : `${where.kind}: no secret stated, as the type's key has none active and the secret resolved is another key's`);
        } else if (!proxied && (where.kind === 'place' || where.kind === 'chat') && ownValue(out, SECRET) === undefined) {
            // Which places a place's connection resolves through is known only when read: one stating a type states
            // its secret too, so that another place's, perhaps another key's, isn't sent in its stead.
            out = stating(out, SECRET, typeof chosen === 'string' ? chosen : '');
            note(`${where.kind}: the secret the connection sent stated with the type`);
        }
    }
    note(`${where.kind}: connection settings stated as they are now`);
    return out;
}

/**
 * The mode the user's level states, as converted: 'text' where its type has two and is used in text completion.
 * @param {Where} where
 */
function userMode(where) {
    const picked = pickedOf(userResolved(where, API), userResolved(where, CHAT_SOURCE), userResolved(where, TEXT_SOURCE));
    return picked && hasModes(picked.type) ? picked.mode : 'chat';
}

/**
 * The user's secrets (`secrets.json`), as the conversions read and write them: set per user.
 * `activeOf`: the secret a connection with a key's type sent where the secret it names (`stated`) is not one of that
 * key's: upstream's active one of the key's, else none (''); undefined where it sends the one it names.
 * @type {{ proxy: (password: string, url: string) => string, activeOf: (key: string, stated: unknown) => string | undefined }}
 */
let secrets = { proxy: () => '', activeOf: () => undefined };

/**
 * @param {string} root the user's folder
 * @returns {typeof secrets}
 */
function secretsAt(root) {
    const manager = new SecretManager({ root });
    /** @type {Map<string, string>} the proxy secrets written, by password and URL: their ids */
    const written = new Map();
    return {
        proxy: (password, url) => {
            const id = `${url}\u0000${password}`;
            if (!written.has(id)) {
                written.set(id, dry ? `(dry run: secret ${written.size + 1})` : manager.writeSecret(PROXY_KEY, password, url || 'Proxy'));
                console.log(`  secret ${written.get(id)}: the proxy password of ${url || 'no proxy URL'}, written`);
            }
            return /** @type {string} */ (written.get(id));
        },
        activeOf: (key, stated) => {
            const own = /** @type {Record<string, { id: string }[]>} */ (fs.existsSync(manager.filePath) ? manager.getAllSecrets() : {})[key];
            if (Array.isArray(own) && own.some(secret => secret.id === stated)) return undefined;
            // With none active, the connection sent no secret: another key's it names now it would send.
            return upstreamActiveSecret({ root }, key) ?? (typeof stated === 'string' && stated !== '' ? '' : undefined);
        },
    };
}

/**
 * @param {Statement[]} list
 * @param {Where} where
 * @returns {Statement[]}
 */
const converted = (list, where) => CHANGES.reduce((now, change) => change(now, where), list);

// ---------------------------------------------------------------------------------------------------------------------
// The store.

/** @param {{ field: number | string, text?: string, json?: string }} v */
const valueOf = v => (v.text !== undefined ? v.text : JSON.parse(/** @type {string} */ (v.json)));

/** @param {any} entity @param {string} field */
const valueAt = (entity, field) => {
    const v = entity?.values.find((/** @type {{ field: unknown }} */ value) => value.field === field);
    return v === undefined ? undefined : valueOf(v);
};

/** @param {unknown} value */
const isMap = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
/** A place's field in the former format: an `{ overrides }` map. */
const overridesOf = (/** @type {unknown} */ value) => {
    const overrides = isMap(value) ? /** @type {any} */ (value).overrides : undefined;
    return isMap(overrides) ? /** @type {Record<string, unknown>} */ (overrides) : {};
};
/** A place's map with its choices made before presets (`bundles`), each at `b:<section>`. */
const mapOf = (/** @type {unknown} */ value) => {
    const bundles = isMap(value) ? /** @type {any} */ (value).bundles : undefined;
    return { ...overridesOf(value), ...(isMap(bundles) ? Object.fromEntries(Object.entries(bundles).map(([section, id]) => [`${BUNDLE}${section}`, id])) : {}) };
};

/**
 * The entities of a type, page by page.
 * @param {any} lib
 * @param {number} type
 */
async function* entitiesOf(lib, type) {
    /** @type {string | null} */
    let after = null;
    for (;;) {
        const { entities, more } = await lib.store.libraryOfType(type, after, PAGE);
        for (const entity of await lib.entities(entities.map((/** @type {{ id: bigint }} */ e) => e.id))) if (entity) yield entity;
        if (!more || entities.length === 0) return;
        after = entities[entities.length - 1].key;
    }
}

/** @type {{ user: string, session: string }} who the converter's writes are made by: set per user */
let actor = { user: '', session: '' };

/**
 * Commits one entity's changes: each field set to a JSON value, or deleted when undefined (and present).
 * @param {any} lib
 * @param {any} entity
 * @param {[string, unknown][]} changes
 * @param {string} label
 */
async function write(lib, entity, changes, label) {
    const kept = changes.filter(([field, value]) => value !== undefined || entity.values.some((/** @type {{ field: unknown }} */ v) => v.field === field));
    if (!kept.length) return;
    console.log(`  ${label}: ${kept.map(([field, value]) => (value === undefined ? `-${field}` : `${field} (${Array.isArray(value) ? `${value.length} statements` : 'set'})`)).join(', ')}`);
    if (dry) return;
    /** @type {object[]} */
    const records = [];
    const writes = historyWrites(await lib.stamper(actor, records));
    for (const [field, value] of kept) {
        const was = entity.values.find((/** @type {{ field: unknown }} */ v) => v.field === field);
        if (value === undefined) records.push(...basedOn(entity, writes.delete(entity.id, field)));
        else records.push(...basedOn(entity, writes.json(entity.id, field, JSON.stringify(value), was?.json)));
    }
    await lib.store.commit(records);
}

/** A list as a field holds it: none when empty. */
const held = (/** @type {Statement[]} */ list) => (list.length ? list : undefined);

/**
 * The store's Plain template preset: made from the shipped file when the store has none.
 * @param {any} lib
 * @param {string} handle
 * @param {any[]} entities the store's presets
 * @param {Map<string, Statement[]>} presets their lists, by key
 * @returns {Promise<Where['plain']>}
 */
async function plainPreset(lib, handle, entities, presets) {
    const had = entities.find(entity => [PLAIN_TEMPLATE, `${PLAIN_TEMPLATE} (Instruct)`].includes(String(valueAt(entity, 'name'))) && holdsSection('template.instruct', singlesIn(presets.get(entity.key) ?? [])));
    if (had) return { key: had.key, statements: presets.get(had.key) ?? [] };
    const file = JSON.parse(fs.readFileSync(path.join(ROOT, 'default', 'content', 'presets', 'instruct', `${PLAIN_TEMPLATE}.json`), 'utf8'));
    const drafts = presetsFromFiles(section => (section === 'template.instruct' ? [{ name: PLAIN_TEMPLATE, file }] : []), hint => keyOf(handle, hint), new Set(entities.map(entity => valueAt(entity, 'name')))).drafts;
    const [draft] = drafts;
    console.log(`  preset ${draft.key}: the Plain template, made`);
    if (!dry) await writeDrafts(lib, drafts, { actor });
    return { key: draft.key, statements: draft.values[PRESET_STATEMENTS] };
}

/**
 * The former format's fields of an entity (`o:`), by name without the prefix.
 * @param {any} entity
 * @returns {Record<string, unknown>}
 */
const oFields = entity => Object.fromEntries(entity.values
    .filter((/** @type {{ field: unknown }} */ v) => typeof v.field === 'string' && v.field.startsWith(OVERRIDE))
    .map((/** @type {any} */ v) => [v.field.slice(OVERRIDE.length), valueOf(v)]));

/**
 * The choices an entity made before presets (`b:`), by their whole names.
 * @param {any} entity
 * @returns {Record<string, unknown>}
 */
const bFields = entity => Object.fromEntries(entity.values
    .filter((/** @type {{ field: unknown }} */ v) => typeof v.field === 'string' && v.field.startsWith(BUNDLE))
    .map((/** @type {any} */ v) => [v.field, valueOf(v)]));

/**
 * @param {any} store the user's store: `lib` and `chats`
 * @param {string} handle
 */
async function convertStore(store, handle) {
    const { lib } = store;
    actor = { user: handle, session: CONVERTER_SESSION };
    made = { handle, taken: new Set(), keys: new Map(), drafts: [], kobold: new Map() };
    secrets = secretsAt(path.join(/** @type {string} */ (dataRoot), handle));
    [converterSession] = await lib.store.chatQuery('ids', { space: SPACE.session, keys: [CONVERTER_SESSION] });

    // Presets first: the user's map resolves through them.
    /** @type {any[]} */
    const presetEntities = [];
    for await (const preset of entitiesOf(lib, TYPE.preset)) presetEntities.push(preset);
    for (const preset of presetEntities) made.taken.add(String(valueAt(preset, 'name') ?? preset.key));
    made.names = new Map(presetEntities.map(preset => [String(valueAt(preset, 'name') ?? preset.key), preset.key]));
    made.former = await formerRecords(lib, entitiesOf);
    /** @type {Map<string, Statement[]>} each preset's list before the changes since statement lists, by key */
    const presets = new Map();
    made.presets = presets;
    connectionPresets = new Map();
    /** @type {Set<string>} the presets in the former format */
    const oldPresets = new Set();
    for (const preset of presetEntities) {
        const since = listNow(/** @type {Statement[]} */ (valueAt(preset, PRESET_STATEMENTS) ?? []), `preset ${preset.key}`);
        const recovered = await recoveredOFields(lib, preset, PRESET_STATEMENTS);
        const old = { ...recovered, ...oFields(preset) };
        if (!Object.keys(old).length) {
            presets.set(preset.key, since);
            continue;
        }
        oldPresets.add(preset.key);
        if (Object.keys(recovered).length) console.log(`  preset ${preset.key}: recovered from history ${Object.keys(recovered).join(', ')}`);
        let statements = (Object.keys(recovered).length ? recoveredBehind : behind)(statementsOf(old, { label: `preset ${preset.key}` }), since);
        // A KoboldAI preset turns KoboldAI's own settings off, as an import of its file states.
        const own = singlesOf({ statements });
        if (holdsSection('preset.kobold', own) && !Object.hasOwn(own, KOBOLD_GUI)) {
            statements = changed(statements, { set: { [KOBOLD_GUI]: false } });
            note(`KoboldAI presets: ${KOBOLD_GUI} stated off`);
        }
        presets.set(preset.key, statements);
    }
    for (const preset of presetEntities) {
        if (!holdsSection('preset.kobold', singlesOf({ statements: presets.get(preset.key) ?? [] }))) continue;
        const name = String(valueAt(preset, 'name') ?? preset.key);
        made.kobold.set(name, preset.key);
        // A file's name other kinds' files had too was told apart by its kind's label (`presetsFromFiles`).
        const plain = name.replace(/ \(KoboldAI\)( \d+)?$/, '');
        if (plain !== name && !made.kobold.has(plain)) made.kobold.set(plain, preset.key);
    }

    // The logit bias lists' presets' keys, before any list choosing one is converted.
    const lists = await biasLists(lib, entitiesOf, presets);
    const biasKeyed = biasKeys(lists, handle);
    made.biasKeyOf = biasKeyOf(biasKeyed, presets, made.names);

    // The user's map, behind the list the app wrote since.
    const userEntity = await lib.entity(TYPE.user, handle);
    const userRecovered = userEntity ? await recoveredOFields(lib, userEntity, SETTINGS_FIELD) : {};
    if (Object.keys(userRecovered).length) console.log(`  user ${handle}: recovered from history ${Object.keys(userRecovered).join(', ')}`);
    const userOld = userEntity ? { ...userRecovered, ...oFields(userEntity), ...bFields(userEntity) } : {};
    // The world the lorebook editor last opened, read with its former record (`lastOpened`).
    const formerLastOpened = userOld[LAST_EDITOR_BOOK];
    const userSince = listNow(/** @type {Statement[]} */ (valueAt(userEntity, SETTINGS_FIELD) ?? []), `user ${handle}`);
    let user = userSince;
    if (Object.keys(userOld).length) {
        /** @type {Record<string, string>} */
        let urls = {};
        const listed = statementsOf({ ...userOld, [LAST_EDITOR_BOOK]: undefined }, { label: `user ${handle}`, servers: found => ((urls = found), []) });
        // The switch of the backend in use's server goes first, as an import puts the switches of what it selects.
        const own = [...(Object.keys(urls).length ? userServers(urls, userOld) : []), ...listed];
        // A recovered value a switched-on preset gives is left out, and still replaces a default the page saved.
        user = behind(withoutGiven(own, presets, `user ${handle}`), Object.keys(userRecovered).length ? sinceRecovered(own, userSince) : userSince);
    }

    // The characters' and groups' settings kept for those not in the library.
    const orphans = /** @type {any[] | undefined} */ (valueAt(userEntity, ORPHANS));
    const oldOrphans = Array.isArray(orphans) && orphans.some(orphan => isMap(orphan?.says?.settings) && !Array.isArray(orphan.says.settings.statements));

    /** @type {Where['plain'] | null} */
    let plain = null;
    const plainNeeded = async () => (plain ??= await plainPreset(lib, handle, presetEntities, presets));
    const where = async (/** @type {Where['kind']} */ kind, /** @type {string} */ label, /** @type {Partial<Where>} */ above = {}) => /** @type {Where} */ ({ kind, label, user, presets, plain: await plainNeeded(), ...above });

    // The presets as they are to be, before the places, which switch on the connection presets made of theirs.
    /** @type {Map<string, Statement[]>} */
    const presetsNow = new Map();
    for (const preset of presetEntities) {
        if (oldPresets.has(preset.key)) presetsNow.set(preset.key, converted(/** @type {Statement[]} */ (presets.get(preset.key)), await where('preset', `preset ${preset.key}`)));
    }
    connectionPresetsOf(presetEntities, presetsNow);

    // The places, each from the list as converted: tabs, devices, worlds, characters and groups, then bookmarks.
    /** The greeting each tab showed for a character, by avatar. @type {Map<string, { tab: string, version: bigint, value: unknown }[]>} */
    const shown = new Map();
    /** @type {Map<string, Statement[]>} each character's list as it is to be, for the greeting to join */
    const characters = new Map();
    /** @type {Map<number, Set<string>>} the characters and groups whose settings are converted, by type: their ids */
    const owners = new Map([[TYPE.character, new Set()], [TYPE.group, new Set()]]);
    for (const [type, kind] of /** @type {const} */ ([[TYPE.tabView, 'tab'], [TYPE.device, 'device'], [TYPE.book, 'world'], [TYPE.character, 'character'], [TYPE.group, 'group']])) {
        for await (const entity of entitiesOf(lib, type)) {
            const label = `${kind} ${entity.key}`;
            const stored = valueAt(entity, PLACE_FIELD);
            if (type === TYPE.character) characters.set(entity.key, Array.isArray(stored) ? stored : []);
            const recovered = isMap(stored) ? null : await recoveredMap(lib, entity, PLACE_FIELD);
            if (!isMap(stored) && !recovered) {
                const swept = sweptList(stored, label);
                if (swept !== stored) await write(lib, entity, [[PLACE_FIELD, swept]], label);
                continue;
            }
            if (recovered) console.log(`  ${label}: its map recovered from history`);
            const greetings = type === TYPE.tabView
                ? (/** @type {string} */ avatar, /** @type {unknown} */ value) => shown.set(avatar, [...(shown.get(avatar) ?? []), { tab: entity.key, version: entity.version, value }])
                : undefined;
            const old = statementsOf(recovered ?? mapOf(stored), { label, greetings });
            const now = converted(recovered ? recoveredBehind(old, listNow(Array.isArray(stored) ? stored : [], label)) : old, await where('place', label));
            if (type === TYPE.character) characters.set(entity.key, now);
            await write(lib, entity, [[PLACE_FIELD, held(now)]], label);
            if (now.length) owners.get(type)?.add(String(entity.id));
        }
    }
    await convertGreetings(lib, shown, characters);
    for await (const marks of entitiesOf(lib, TYPE.bookmarkSettings)) {
        /** @type {[string, unknown][]} */
        const changes = [];
        for (const field of await fieldsOf(lib, marks.id)) {
            if (typeof field !== 'string' || !field.startsWith(BOOKMARK_FIELD)) continue;
            const stored = valueAt(marks, field);
            const label = `bookmark ${field}`;
            const recovered = isMap(stored) ? null : await recoveredMap(lib, marks, field);
            if (!isMap(stored) && !recovered) {
                const swept = sweptList(stored, label);
                if (swept !== stored) changes.push([field, swept]);
                continue;
            }
            if (recovered) console.log(`  ${label}: its map recovered from history`);
            const old = statementsOf(recovered ?? mapOf(stored), { label });
            changes.push([field, held(converted(recovered ? recoveredBehind(old, listNow(Array.isArray(stored) ? stored : [], label)) : old, await where('place', label)))]);
        }
        await write(lib, marks, changes, `bookmarks of tree ${marks.key}`);
    }

    await convertChats(store, where);

    // The user's and the presets' lists last: the places above were converted against them as the former format had them.
    const biasDrafts = biasPresetsOf(lists, biasKeyed, { presets, names: /** @type {Map<string, string>} */ (made.names), taken: made.taken });
    for (const draft of biasDrafts) console.log(`  preset ${draft.key}: "${draft.values.name}", a logit bias list${lists.find(list => biasKeyed.get(list.name) === draft.key)?.recovered ? ', recovered from history' : ''}`);
    made.drafts.push(...biasDrafts);
    if (!dry && made.drafts.length) await writeDrafts(lib, made.drafts, { actor });
    /** @type {Map<string, Statement[]>} each preset's list as written, by key */
    const presetsWritten = new Map(presets);
    for (const preset of presetEntities) {
        const label = `preset ${preset.key}`;
        if (!oldPresets.has(preset.key)) {
            const stored = valueAt(preset, PRESET_STATEMENTS);
            const swept = sweptList(stored, label);
            if (Array.isArray(swept)) presetsWritten.set(preset.key, swept);
            if (swept !== stored) await write(lib, preset, [[PRESET_STATEMENTS, swept]], label);
            continue;
        }
        const now = withConnectionSwitches(/** @type {Statement[]} */ (presetsNow.get(preset.key)));
        presetsWritten.set(preset.key, now);
        await write(lib, preset, [...Object.keys(oFields(preset)).map(name => /** @type {[string, unknown]} */ ([`${OVERRIDE}${name}`, undefined])), [PRESET_STATEMENTS, now]], label);
    }
    const listIds = lists.flatMap(list => list.ids);
    if (listIds.length) {
        console.log(`  the logit bias lists ${lists.filter(list => list.ids.length).map(list => JSON.stringify(list.name)).join(', ')}, presets now: deleted`);
        if (!dry) {
            /** @type {object[]} */
            const records = [];
            records.push(...deletions(listIds, await lib.stamper(actor, records)));
            await lib.store.commit(records);
        }
    }
    if (userEntity) {
        const label = `user ${handle}`;
        /** @type {[string, unknown][]} */
        const changes = Object.keys(userOld).map(name => [name.startsWith(BUNDLE) ? name : `${OVERRIDE}${name}`, undefined]);
        const stored = valueAt(userEntity, SETTINGS_FIELD);
        let list = /** @type {Statement[]} */ (Object.keys(userOld).length ? converted(user, await where('user', label)) : sweptList(stored, label) ?? []);
        // The user's choice of a list a save of the page's settings deleted since 337ba42b0.
        const back = Array.isArray(list) ? await deletedSelection(lib, userEntity.id, SETTINGS_FIELD, list, presetsWritten) : undefined;
        if (back) {
            console.log(`  ${label}: its choice of the logit bias list ${JSON.stringify(back.statement.value)}, recovered from history`);
            list = biasSwitched(putBack(list, back), label);
        }
        // Upstream used "Default (none)" where nothing chose a list.
        const fallback = lists.length && !givesBias(list, presetsWritten) ? made.biasKeyOf?.(DEFAULT_LIST) : undefined;
        if (fallback !== undefined) {
            console.log(`  ${label}: the logit bias preset ${fallback}, of the list "${DEFAULT_LIST}", switched on`);
            list = [...list, switchStatement(fallback)];
        }
        const opened = await lastOpened(lib, userEntity.id, list, formerLastOpened);
        if (opened) {
            if (opened.list !== list) console.log(`  ${label}: the world the lorebook editor last opened, ${JSON.stringify(opened.key)}, stated as world_info/last_opened`);
            if (opened.clear) console.log(`  ${label}: the former record of the world the lorebook editor last opened cleared`);
            list = opened.list;
        }
        if (Object.keys(userOld).length) changes.push([SETTINGS_FIELD, held(list)]);
        else if (JSON.stringify(list) !== JSON.stringify(stored ?? [])) changes.push([SETTINGS_FIELD, held(list)]);
        if (oldOrphans) {
            const next = structuredClone(orphans);
            for (const orphan of next ?? []) {
                const settings = orphan?.says?.settings;
                if (!isMap(settings) || Array.isArray(settings.statements)) continue;
                const label = `settings kept for ${orphan.key}, not in the library`;
                orphan.says.settings = { statements: converted(statementsOf(mapOf(settings), { label }), await where('place', label)) };
            }
            changes.push([ORPHANS, next]);
        } else if (Array.isArray(orphans)) {
            let more = false;
            const next = orphans.map(orphan => {
                const statements = orphan?.says?.settings?.statements;
                const swept = sweptList(statements, `settings kept for ${orphan?.key}, not in the library`);
                if (swept === statements) return orphan;
                more = true;
                return { ...orphan, says: { ...orphan.says, settings: { ...orphan.says.settings, statements: swept } } };
            });
            if (more) changes.push([ORPHANS, next]);
        }
        await write(lib, userEntity, changes, label);
        if (opened?.clear && !dry) await lib.store.commit([opened.clear]);
        await listOwners(lib, handle, owners);
    }
}

/**
 * Lists in the user's lists of characters and groups each one whose settings were converted: only those listed are
 * read, and a save by the app since statement lists, which didn't read the former maps, left them out.
 * @param {any} lib
 * @param {string} handle
 * @param {Map<number, Set<string>>} owners by type, their ids
 */
async function listOwners(lib, handle, owners) {
    const user = await lib.entity(TYPE.user, handle);
    if (!user) return;
    const { values, lists } = storedValues(user);
    /** @type {string[]} */
    const added = [];
    for (const [type, list] of /** @type {const} */ ([[TYPE.character, USER_LISTS.characters], [TYPE.group, USER_LISTS.groups]])) {
        const listed = lists.get(list) ?? [];
        const missing = [...owners.get(type) ?? []].filter(id => !listed.includes(id));
        if (!missing.length) continue;
        lists.set(list, [...listed, ...missing]);
        added.push(...missing);
    }
    if (!added.length) return;
    console.log(`  user ${handle}: entities ${added.join(', ')} listed as characters or groups stating settings`);
    if (dry) return;
    /** @type {object[]} */
    const records = [];
    records.push(...valueRecords(user.id, user, { values, lists }, historyWrites(await lib.stamper(actor, records))));
    await lib.store.commit(records);
}

/**
 * The greeting the tabs showed for each character, stated at the character: the one of the tab changed last, with that
 * tab as the session its later moves are ordered in.
 * @param {any} lib
 * @param {Map<string, { tab: string, version: bigint, value: unknown }[]>} shown
 * @param {Map<string, Statement[]>} characters each character's list as it is to be
 */
async function convertGreetings(lib, shown, characters) {
    for (const [avatar, tabs] of shown) {
        const character = await lib.entity(TYPE.character, avatar);
        if (!character) {
            note('a greeting tabs showed for a character not in the library left out');
            continue;
        }
        const last = tabs.reduce((a, b) => (b.version > a.version ? b : a));
        const value = /** @type {any} */ (last.value);
        if (!value || !Number.isInteger(value.id) || !Number.isSafeInteger(value.order)) continue;
        if (new Set(tabs.map(t => JSON.stringify(/** @type {any} */ (t.value)?.id))).size > 1) console.warn(`  character ${avatar}: the tabs showed other greetings; the one tab ${last.tab} changed last showed is kept`);
        const had = characters.get(avatar) ?? [];
        if (singlesOf({ statements: had })[GREETING] !== undefined) continue;
        const statements = changed(had, { put: [{ set: nameIs(GREETING), aspect: VALUE, value: { id: value.id, order: value.order, session: last.tab } }] });
        await write(lib, character, [[PLACE_FIELD, statements]], `character ${avatar}, the greeting shown`);
    }
}

/**
 * The statements in a chat's state, former and current, by key.
 * @param {{ field: string, json: string }[]} state
 * @returns {Map<string, unknown>}
 */
const stateMap = state => new Map(state.filter(e => e.field.startsWith(CHAT_SETTING) || e.field.startsWith(CHAT_STATEMENTS) || e.field.startsWith(CHAT_CHOICE)).map(e => [e.field, JSON.parse(e.json)]));

/**
 * Each chat's statements in the former shapes (`chatListOf`), at its root and at each message stating one, as the list
 * the app reads there now, behind the list the app wrote there since: the root's at `stmt:settings`, a message's own at
 * `stmt:settings:<message>`. The former keys are taken back: unset at the root, reverted at a message.
 * @param {any} store the user's store: `lib` and `chats`
 * @param {(kind: Where['kind'], label: string, above?: Partial<Where>) => Promise<Where>} where
 */
async function convertChats(store, where) {
    const { lib, chats } = store;
    const isOld = (/** @type {unknown} */ key) => typeof key === 'string' && (key.startsWith(CHAT_SETTING) || key.startsWith(CHAT_CHOICE));
    /** A chat key's name in a former map: a setting's name, or a choice's `b:<section>`. */
    const nameOf = (/** @type {string} */ key) => (key.startsWith(CHAT_CHOICE) ? `${BUNDLE}${key.slice(CHAT_CHOICE.length)}` : key.slice(CHAT_SETTING.length));
    /** @param {Record<string, unknown>} own @param {Map<string, unknown>} above @param {string} label */
    const ownList = (own, above, label) => (Object.keys(own).length ? chatListOf(own, above, label) : []);
    for (const type of [TYPE.character, TYPE.group]) {
        for await (const owner of entitiesOf(lib, type)) {
            const tree = owner.id;
            const label = `chat of ${owner.key}`;
            /** @type {{ at: bigint | null, key: string | null, list: Statement[], taken: string[] }[]} */
            const found = [];
            const root = stateMap(await lib.store.chatQuery('state', { tree }));
            const rootKeys = [...root.keys()].filter(isOld);
            const rootOwn = Object.fromEntries(rootKeys.map(field => [nameOf(field), root.get(field)]));
            const rootSince = /** @type {Statement[]} */ (Array.isArray(root.get(CHAT_STATEMENTS)) ? root.get(CHAT_STATEMENTS) : []);
            const rootOld = ownList(rootOwn, new Map(), label);
            if (Object.keys(rootOwn).length) {
                found.push({ at: null, key: null, list: converted(behind(rootOld, rootSince), await where('chat', label)), taken: rootKeys });
            } else {
                const swept = sweptList(rootSince, label);
                if (swept !== rootSince) found.push({ at: null, key: null, list: swept, taken: [] });
            }
            // Each message with what a list above it turned instruct mode and always-add-name to.
            /** @type {[bigint | null, Partial<Where>][]} */
            const queue = [[null, { instructOn: /** @type {boolean | undefined} */ (ownValue(rootOld, ENABLED)), alwaysName: /** @type {boolean | undefined} */ (ownValue(rootOld, ALWAYS_NAME)) }]];
            while (queue.length) {
                const [parent, above] = queue.shift() ?? [null, {}];
                for (const message of await chats.children(tree, parent)) {
                    const active = (await lib.store.chatQuery('activeChanges', { message })).map((/** @type {{ key: unknown }} */ c) => c.key);
                    const keys = active.filter(isOld);
                    if (!keys.length) {
                        queue.push([message, above]);
                        if (active.includes(chatStatementsAt(message))) {
                            const since = stateMap(await lib.store.chatQuery('state', { tree, at: message })).get(chatStatementsAt(message));
                            const swept = sweptList(since, label);
                            if (swept !== since) found.push({ at: message, key: chats.externalId((await chats.stored([message])).get(message)), list: /** @type {Statement[]} */ (swept), taken: [] });
                        }
                        continue;
                    }
                    const here = stateMap(await lib.store.chatQuery('state', { tree, at: message }));
                    const since = /** @type {Statement[]} */ (Array.isArray(here.get(chatStatementsAt(message))) ? here.get(chatStatementsAt(message)) : []);
                    const aboveState = parent === null ? root : stateMap(await lib.store.chatQuery('state', { tree, at: parent }));
                    /** @type {Record<string, unknown>} */
                    const own = {};
                    for (const key of keys) {
                        if (here.has(key)) own[nameOf(key)] = here.get(key);
                        else note('a chat message taking a statement back for what is under it, which a statement list can\'t say: left out');
                    }
                    const old = ownList(own, aboveState, label);
                    queue.push([message, {
                        instructOn: /** @type {boolean | undefined} */ (ownValue(old, ENABLED)) ?? above.instructOn,
                        alwaysName: /** @type {boolean | undefined} */ (ownValue(old, ALWAYS_NAME)) ?? above.alwaysName,
                    }]);
                    found.push({ at: message, key: chats.externalId((await chats.stored([message])).get(message)), list: converted(behind(old, since), await where('chat', label, above)), taken: keys });
                }
            }
            for (const { at, key, list, taken } of found) {
                const field = at === null ? CHAT_STATEMENTS : chatStatementsAt(at);
                console.log(`  ${label}${at === null ? ', at its root' : `, at message ${key}`}: ${list.length} statements at ${field}${taken.length ? `, taking back ${taken.join(', ')}` : ''}`);
                if (dry) continue;
                const set = list.length ? { [field]: list } : {};
                const unset = [...(at === null ? taken : []), ...(list.length ? [] : [field])];
                const done = await chats.mergeMetadata({ tree, at: key, set, unset, actor: { user: actor.user, session: null } });
                if (!done.ok) throw new Error(`the ${label} wasn't converted: ${done.reason}`);
                if (key !== null && taken.length) {
                    const reverted = await chats.revertStatements({ tree, at: key, keys: taken, actor: { user: actor.user, session: null } });
                    if (!reverted.ok) throw new Error(`the ${label} wasn't converted: ${reverted.reason}`);
                }
            }
        }
    }
}

/** The session the converter's writes are stamped with. */
const CONVERTER_SESSION = 'convert-settings-statements';

setStoreEngine(() => loadEngine().binding);
const handles = (args.user ? [args.user] : fs.readdirSync(dataRoot, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name))
    .filter(handle => fs.existsSync(path.join(dataRoot, handle, STORE_DIR)))
    .sort();
if (!handles.length) {
    console.error(`No user folder under ${dataRoot} holds a ${STORE_DIR}/ folder.`);
    process.exit(1);
}
const holders = processesHolding(handles.map(handle => fs.realpathSync(path.join(dataRoot, handle, STORE_DIR))));
if (holders?.length) {
    console.error(`The stores are open in another process (${holders.join(', ')}); stop the server first.`);
    process.exit(1);
}
try {
    for (const handle of handles) {
        console.log(`${handle}${dry ? ' (dry run)' : ''}`);
        await convertStore(await userStore({ root: path.join(dataRoot, handle) }, handle), handle);
    }
    for (const [what, times] of report) console.log(`${what}: ${times}`);
} finally {
    await closeUserStores();
}
