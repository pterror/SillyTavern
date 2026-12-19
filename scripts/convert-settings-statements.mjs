// One-off migration from the pre-statement-list settings format (14c3ba8db: user and preset `o:` fields,
// `{ overrides }` maps at places, chat `setting:` keys) to statement lists (docs/design/settings.md).
// Run once with the server stopped, then delete.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = `Usage: bun scripts/convert-settings-statements.mjs --data-root <data folder> [--user <handle>] [--dry-run]
Converts pre-statement-list settings to statement lists in each user folder with a store/ (or only --user):
- user and preset o: fields
- { overrides } maps at tabs, devices, worlds, characters, groups and bookmarks, including settings kept for
  characters and groups not in the library
- chat setting: keys at the root and at messages
Existing statement lists are kept and take precedence. If a later save deleted o: fields or replaced a map, the
newest old values are recovered from store history; a later statement that only restates the default yields to them.
Also:
- proxy password -> secret in secrets.json
- connection with a user URL -> states its key's active secret (no longer a fallback)
- logit bias lists -> presets, switched on where chosen (recovered from history if deleted after 337ba42b0)
- power_user.wi_last_editor_book -> user world_info/last_opened
Converted old-format data is deleted, so a rerun is a no-op. --dry-run prints changes without writing.
Run with the server stopped.`;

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
/** Pre-preset (54a149325) section choice: `b:<section>` at the user, `bundles` in a place map, `bundle:<section>` in
 * a chat (former-choices.mjs). */
const BUNDLE = 'b:';
const SETTINGS_FIELD = `${STATEMENT_PREFIX}settings`;
const PRESET_STATEMENTS = 'statements';
const ORPHANS = 's:orphans';
const PAGE = 500;

/** @type {Map<string, number>} note -> count, printed at the end */
const report = new Map();
const note = (/** @type {string} */ what) => report.set(what, (report.get(what) ?? 0) + 1);

// ---------------------------------------------------------------------------------------------------------------------
// Setting names. The old format used page paths (`power_user.…`), `<section>/<file key>` (`preset.openai/temperature`,
// `template.instruct/input_sequence`), or connection names; all map to schema names. Settings removed since keep
// their last names (GONE) so conversions can read and then drop them.

/**
 * Settings removed from the schema since statement lists, as of 0eb7cf071. Read by conversions, then dropped.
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
 * Connection settings before f318ddff6 (type/mode/url/model/secret): name -> [page paths, default].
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
/** Old page paths that no longer map to the setting. */
const MOVED_PAGES = Object.freeze({ 'context/single_line': ['power_user.single_line'] });
const GONE_PAGES = new Map([...Object.entries(GONE).map(([name, { page }]) => /** @type {[string, string[]]} */ ([name, page])), ...Object.entries(MOVED_PAGES)]
    .flatMap(([name, page]) => page.map(at => /** @type {[string, string]} */ ([at, name]))));
/** @param {string} at a page's path */
const settingAt = at => GONE_PAGES.get(at) ?? settingAtPage(at);

/** Old connection settings (`OLD_CONNECTION`) read by the conversions. */
const API = 'connection/api';
const CHAT_SOURCE = 'connection/chat/source';
const TEXT_SOURCE = 'connection/text/source';
const TEXT_URL = 'connection/text/url';
const PROXY_URL = 'connection/proxy/url';
const KOBOLD_URL = 'connection/kobold/url';
const TYPE_NOW = 'connection/type';
const MODE_NOW = 'connection/mode';
const URL_NOW = 'connection/url';
const MODEL_NOW = 'connection/model';
const SECRET = 'connection/secret';
if (![TYPE_NOW, MODE_NOW, URL_NOW, MODEL_NOW, SECRET].every(name => schemaOf(name) !== undefined)) throw new Error('schema lacks connection/{type,mode,url,model,secret}');

/** Per-backend server URL before `connection/text/url`. */
const OLD_TEXT_URL = /^connection\/text\/([^/]+)\/url$/;
/** `view/greeting/<avatar>` at a tab, replaced by `greeting` at the character. */
const OLD_GREETING = 'view/greeting/';
const GREETING = 'greeting';
/** Preset list order; obsolete since presets are switched on. Dropped. */
const RETIRED = Object.freeze(['power_user.preset_order', 'preset_order']);
/** Now the user's `world_info/last_opened` (a353618c0). */
const LAST_EDITOR_BOOK = 'power_user.wi_last_editor_book';
/** KoboldAI preset choice: `gui` -> `KOBOLD_GUI` on; a preset name -> that preset on, `KOBOLD_GUI` off.
 * Page path first, then the older top-level key. */
const KOBOLD_CHOICES = Object.freeze(['kai_settings.preset_settings', 'preset_settings']);
const KOBOLD_GUI = /** @type {string} */ (settingAtPage('kai_settings.gui_settings'));

/** View setting -> [old name, old encoding]. `folder`: text, 'none' means unset. */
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
/** Old per-tag filter keys: `view/<list>_tag_<id>` (tag state), `view/<list>_TagFilterState_<FAV|GROUP>`,
 * `view/<list>_tagname_<id>` (name copy, dropped). Now one value per list. */
const OLD_TAG_FILTER = /^view\/(CharacterList|GroupCandidates|GroupMembers)_(?:tag_(.+)|tagname_.+|TagFilterState_(FAV|GROUP))$/;
const TAG_FILTERS = Object.freeze({ CharacterList: 'character_list/tag_filters', GroupCandidates: 'group_candidates/tag_filters', GroupMembers: 'group_members/tag_filters' });

/** Settings removed before this migration (unread, or Extras API), by old name and page path. Dropped. */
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

/** `<section>/<file key>` -> setting name. */
const OLD_FILE_NAMES = new Map([...Object.entries(SETTINGS), ...Object.entries(GONE)].flatMap(([name, data]) => {
    const { file, sections = [] } = /** @type {{ file?: string, sections?: string[] }} */ (data);
    return file === undefined ? [] : sections.map(section => /** @type {[string, string]} */ ([`${section}/${file}`, name]));
}));

/** Setting name -> old names, for matching old prefixes. @type {Map<string, string[]>} */
const OLD_NAMES = new Map();
for (const [old, now] of [...OLD_FILE_NAMES, ...Object.entries(OLD_VIEW).map(([old, [now]]) => [old, now])]) OLD_NAMES.set(now, [...(OLD_NAMES.get(now) ?? []), old]);

/**
 * Unknown names are kept as is and noted.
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
    note(`unknown setting ${JSON.stringify(old)}: kept unconverted`);
    return old;
}

/**
 * @param {string} old
 * @param {unknown} value
 * @returns {{ name: string, value: unknown } | null | undefined} undefined if `old` isn't a view setting, null if unset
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
 * Predicate for an old `on/…` or `order/…` suffix: `''` is every setting; a trailing `/` is a prefix over current and
 * old names (`view/` -> VIEW_SETTINGS); otherwise one setting. Null if the prefix matches nothing.
 * @param {string} name suffix after `on/` or `order/`
 * @returns {Predicate | null}
 */
function predicateOf(name) {
    if (name === '') return true;
    if (!name.endsWith('/')) return nameIs(nameNow(name));
    if (name === 'view/') return VIEW_SETTINGS;
    // Per-backend connection/text/<backend>/url settings collapsed into TEXT_URL.
    const names = settingNames().filter(setting => setting.startsWith(name)
        || OLD_NAMES.get(setting)?.some(old => old.startsWith(name))
        || (setting === TEXT_URL && /^connection\/(text\/([^/]+\/)?)?$/.test(name)));
    if (!names.length) return null;
    return names.length === 1 ? nameIs(names[0]) : { or: names.map(setting => nameIs(setting)) };
}

/**
 * Old cascade precedence: exact name, then prefixes longest first, then `''`.
 * @param {string} name
 */
const rankOf = name => (name === '' ? 0 : name.endsWith('/') ? name.length : Number.MAX_SAFE_INTEGER);

// ---------------------------------------------------------------------------------------------------------------------
// Old maps -> statement lists.

/**
 * Per-user conversion state. `keys`: server preset key by `${type}\0${url}`; `kobold`: KoboldAI preset key by name.
 * @type {{ handle: string, taken: Set<string>, keys: Map<string, string>, drafts: import('../src/settings-model/entity-draft.js').EntityDraft[], kobold: Map<string, string>, presets?: Map<string, Statement[]>, names?: Map<string, string>, former?: Awaited<ReturnType<typeof formerRecords>>, biasKeyOf?: (name: string) => string | undefined }}
 */
let made = { handle: '', taken: new Set(), keys: new Map(), drafts: [], kobold: new Map() };

/**
 * Gets or makes the "<type> server[ n]" preset for a backend and URL, as the upstream import does.
 * @param {string} type
 * @param {string} url
 * @param {string} hint key hint
 * @returns {string} preset key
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
    // `presets` gets the old-format statements (for resolving old data), `drafts` the current ones.
    made.presets?.set(key, singles({ [TEXT_SOURCE]: type, [TEXT_URL]: url }));
    const picked = typeOfPickers('textgenerationwebui', undefined, type);
    const now = picked ? { [TYPE_NOW]: picked.type, ...(hasModes(picked.type) ? { [MODE_NOW]: picked.mode } : {}), [URL_NOW]: url } : {};
    const active = picked ? secrets.activeOf(secretKeyOf(picked.type, picked.mode, undefined), undefined) : undefined;
    if (active !== undefined) now[SECRET] = active;
    made.drafts.push(presetDraft(key, name, singles(now)));
    console.log(`  preset ${key}: "${name}" (server for ${type})`);
    return key;
}

/**
 * Non-user place: the URL of the place's own backend becomes TEXT_URL; each other backend's becomes a server preset
 * switched on at the place.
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
        console.log(`  ${label}: server for ${type} (not its backend) -> preset ${key}, switched on`);
        out.push(switchStatement(key));
    }
    return out;
}

/**
 * User place: each backend's URL becomes a server preset; returns the switch for the active backend's preset.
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
            console.log(`  preset ${key} switched on at user (active backend)`);
        }
    }
    return out;
}

/**
 * Drops REMOVED_BEFORE settings and renames page paths to setting names.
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
            note(`dropped removed setting ${name}`);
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
 * Converts a place's overrides map. Output order: KoboldAI preset switch, values (map order), server statements from
 * `servers`, `order/…`, then `on/…`, most specific first. The old cascade read only the most specific `on/…` map per
 * setting, so a less specific switch excludes settings a more specific one names; switches within one map keep map
 * order (= preset read order). `view/greeting/<avatar>` goes to `greetings`. KoboldAI 'gui' -> `KOBOLD_GUI` on;
 * a preset name -> that preset on, `KOBOLD_GUI` off.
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
    /** @type {Statement[]} */
    const switched = [];
    /** @type {{ section: string, key: string }[]} pre-preset section choices */
    const bundled = [];
    /** @type {Map<string, { selected: string[], excluded: string[], favorites?: string, groups?: string }>} by list setting */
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
            else note(`${label}: dropped view/greeting outside a tab`);
        } else if (KOBOLD_CHOICES.includes(field)) {
            if (field === 'preset_settings' && Object.hasOwn(overrides, 'kai_settings.preset_settings')) continue;
            if (value === 'gui') values.push({ set: nameIs(KOBOLD_GUI), aspect: VALUE, value: true });
            else if (typeof value === 'string' && value !== '') {
                const key = made.kobold.get(value);
                if (key === undefined) note(`unknown KoboldAI preset ${JSON.stringify(value)}: choice dropped, ${KOBOLD_GUI} off`);
                else switched.push(switchStatement(key));
                values.push({ set: nameIs(KOBOLD_GUI), aspect: VALUE, value: false });
            }
        } else if (field === LAST_EDITOR_BOOK) note(`${label}: dropped ${LAST_EDITOR_BOOK} outside the user`);
        else if (RETIRED.includes(field)) note(`dropped ${field} (obsolete with preset switches)`);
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
        if (/^connection\/text\/[^/]+\/(url)?$/.test(name)) note(`on/${name} was per-backend: now also switches ${TEXT_URL}`);
        if (predicateOf(name) !== null) return true;
        note(`no setting matches prefix ${JSON.stringify(name)}: order/switches dropped`);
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
    // Pre-preset choices go last, and are dropped if the level already switches on a preset of that section.
    for (const { section, key } of bundled) {
        const chosen = out.some(statement => statement.value === true && statement.aspect.startsWith(SWITCH) && holdsSection(section, singlesOf({ statements: made.presets?.get(statement.aspect.slice(SWITCH.length)) ?? [] })));
        if (chosen) note(`${label}: dropped pre-preset ${section} choice (a ${section} preset is already on)`);
        else out.push(switchStatement(key));
    }
    return listNow(out, label);
}

/**
 * Resolves a pre-preset (54a149325) choice to the section's preset of the same name, else one made by `presetOfRecord`.
 * @param {string} section
 * @param {unknown} ref chosen entity id or key
 * @param {string} label
 * @returns {string | undefined} preset key
 */
function bundlePreset(section, ref, label) {
    const record = made.former?.chosen(section, ref);
    if (!record || !made.names || !made.presets) {
        note(`${label}: pre-preset ${section} choice names nothing: dropped`);
        return undefined;
    }
    const found = presetOfRecord(record, { names: made.names, presets: made.presets, taken: made.taken, newKey: hint => keyOf(made.handle, hint), biasKeyOf: made.biasKeyOf });
    for (const warning of found.warnings) note(warning);
    if (found.draft) {
        made.drafts.push(found.draft);
        console.log(`  preset ${found.key}: "${found.name}" (pre-preset ${record.section} choice)`);
    }
    return found.key;
}

/**
 * Drops unconditional values that a switched-on preset already gives. The old user map held every page value, which
 * as statements would shadow other presets.
 * @param {Statement[]} statements
 * @param {Map<string, Statement[]>} presets by key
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
    if (dropped.length) console.log(`  ${label}: dropped ${dropped.length} value(s) given by a preset: ${dropped.join(', ')}`);
    return kept;
}

/**
 * Merges a chat place's old `setting:` keys into one list: `setting:<name>` values, `setting:on/<name>` and
 * `setting:order/<name>` maps, and a list at `setting:` (14c3ba8db, until `stmt:settings`), in that read order.
 * A message's `on/` map replaced its parent's, so ids only the parent switched are reset to the default
 * (levels on, presets off).
 * @param {Record<string, unknown>} own `setting:` keys at this place, prefix stripped
 * @param {Map<string, unknown>} above inherited state by key; empty at the root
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
 * Converted old list overlaid by the newer list the app wrote since.
 * @param {Statement[]} old
 * @param {Statement[]} since
 * @returns {Statement[]}
 */
const behind = (old, since) => changed(old, { put: since });

/**
 * True if the statement only restates the old default, as a whole-page save wrote for values it couldn't read.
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
 * For data recovered from history: drops later statements that only restate the default for something `old` states
 * (the page couldn't read the old data, so a save wrote defaults). Other later values are real edits and are kept.
 * @param {Statement[]} old converted old data
 * @param {Statement[]} since
 */
const sinceRecovered = (old, since) => {
    const subjects = new Set(old.map(subjectOf));
    return since.filter(statement => !(subjects.has(subjectOf(statement)) && sayingDefault(statement)));
};
/** `behind` for data recovered from history. @param {Statement[]} old @param {Statement[]} since */
const recoveredBehind = (old, since) => behind(old, sinceRecovered(old, since));

// ---------------------------------------------------------------------------------------------------------------------
// History. A later app save may have deleted `o:` fields or replaced a place map; the newest old values are recovered
// from store history. Converter writes carry its session (`CONVERTER_SESSION`); entities it already wrote are skipped.

/** @type {bigint | null} converter session id in the current store; null until it writes */
let converterSession = null;

/**
 * Newest first.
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
 * Current and historical fields.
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
 * Deleted `o:` fields (prefix stripped) and `b:` fields (full name) with their newest historical values.
 * Empty if the converter already wrote this entity.
 * @param {any} lib
 * @param {any} entity
 * @param {string} listField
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
 * Newest old-format map in the field's history; null if none or the converter wrote the field.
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
// Schema changes since statement lists, applied to each converted list. Each returns the input array when unchanged.

/**
 * Context for a change. `user` and `presets` (by key) are the converted old-format lists, for resolving unstated
 * values; `plain` is the Plain template preset; `instructOn`/`alwaysName` are inherited from a parent chat list.
 * @typedef {{ kind: 'user' | 'preset' | 'place' | 'chat', label: string, user: Statement[], presets: Map<string, Statement[]>, plain: { key: string, statements: Statement[] }, instructOn?: boolean, alwaysName?: boolean }} Where
 */

/** Removed since statement lists and read by no other change. Dropped. */
const REMOVED = new Set(['trim_spaces', 'collapse_newlines']);

/** Old chat-completion text setting -> `{ setting, shipped }` (shared setting now, upstream default). */
const FOLDED = Object.fromEntries(Object.entries(FOLDED_CC_KEYS).map(([key, folded]) => [`chat/${key}`, folded]));
const PROMPTS = /** @type {string} */ (settingAtPage('oai_settings.prompts'));
/** Default `main`/`jailbreak` prompt texts, keyed by their current setting. */
const SHIPPED_TEXTS = foldedPrompts([{ identifier: 'main', content: 'Write {{char}}\'s next reply in a fictional chat between {{group}} and {{user}}.' }, { identifier: 'jailbreak', content: '' }]).texts;

/**
 * Replaces the list's unconditional statement of `name` with `value`, prepended.
 * @param {Statement[]} list
 * @param {string} name
 * @param {unknown} value
 */
const stating = (list, name, value) => [{ set: nameIs(name), aspect: VALUE, value }, ...list.filter(statement => singleOf(statement) !== name)];

/**
 * Unconditional value of `name` in the list, or undefined.
 * @param {Statement[]} list
 * @param {string} name
 */
const ownValue = (list, name) => list.find(statement => singleOf(statement) === name)?.value;

/**
 * True if the list states a FOLDED setting, or prompts whose `main`/`jailbreak` hold text instead of markers.
 * @param {Statement[]} list
 */
const touchesFolded = list => list.some(statement => {
    const name = singleOf(statement);
    return name !== undefined && (Object.hasOwn(FOLDED, name) || (name === PROMPTS && Object.keys(foldedPrompts(statement.value).texts).length > 0));
});

/**
 * Moves FOLDED texts to their shared settings unless default or already stated; turns `main`/`jailbreak` into markers.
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
/** Sequences derived from another. Old: '' meant "use the other", null meant empty. Now: unset means "use the other". */
const STANDING_IN = Object.fromEntries(Object.entries(DERIVED_SEQUENCES).filter(([key]) => !key.startsWith('system_')).map(([key, from]) => [`instruct/${key}`, `instruct/${from}`]));
/** Instruct defaults before the Plain template and derived sequences. `skip_examples` had no default (read as false). */
const OLD_DEFAULTS = Object.freeze({
    [ENABLED]: false, [SAME]: false, 'instruct/wrap': true, 'instruct/input_sequence': '### Instruction:', 'instruct/output_sequence': '### Response:',
    'instruct/input_suffix': '', 'instruct/output_suffix': '', 'instruct/system_sequence': '', 'instruct/system_suffix': '', 'instruct/names_behavior': 'force',
    'instruct/skip_examples': false, ...Object.fromEntries(Object.keys(STANDING_IN).map(name => [name, ''])),
});
/**
 * Default as of statement lists, in upstream's value form.
 * @param {string} name
 * @returns {unknown}
 */
const oldDefault = name => (Object.hasOwn(OLD_DEFAULTS, name) ? OLD_DEFAULTS[name] : Object.hasOwn(GONE, name) ? GONE[name].default : valueBefore(name, schemaOf(name)?.default));

/**
 * Rewrites instruct statements for derived sequences: drops system sequences when `system_same_as_user`, drops
 * STANDING_IN values of '', turns null into ''.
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
 * Catalog with old defaults, for resolving old data.
 * @param {Map<string, Statement[]>} presets
 */
const oldCatalog = presets => ({
    schemaOf: (/** @type {string} */ name) => (Object.hasOwn(OLD_DEFAULTS, name) || Object.hasOwn(GONE, name) ? { ...schemaOf(name), default: oldDefault(name), defaultFrom: undefined } : schemaOf(name)),
    preset: (/** @type {string} */ key) => presets.get(key),
});
/** @param {Statement[]} list */
const singlesIn = list => Object.fromEntries(list.map(statement => [singleOf(statement), true]).filter(([name]) => name !== undefined));
/** True if the preset holds only instruct settings. */
const isTemplate = (/** @type {Statement[]} */ list) => {
    const names = Object.keys(singlesIn(list));
    return names.length > 0 && names.every(name => name.startsWith('instruct/'));
};
/** @param {Where} where */
const userResolved = (where, /** @type {string} */ name) => resolveField([{ level: 'user', statements: where.user }], name, oldCatalog(where.presets)).value;
/**
 * Resolved Plain template values. `alwaysName === false` sets NAME_REPLY off: upstream's `Name: text` lines named the
 * reply only with always-add-name on (outside groups).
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
 * Instruct values the user place generated with; Plain template values when instruct mode was off.
 * @param {Where} where
 * @param {boolean} [on] force instruct mode on
 * @param {unknown} [alwaysName] used when instruct mode is off; defaults to the user's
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
 * Instruct change for a preset: `instruct/enabled` false -> Plain template switched on; true -> dropped.
 * Templates also state old defaults that have since changed.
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
 * Unconditional value at the place, else from a preset it switches on.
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
    (list) => {
        const out = list.filter(statement => !REMOVED.has(/** @type {string} */ (singleOf(statement))));
        if (out.length !== list.length) note('dropped trim_spaces/collapse_newlines');
        return out.length === list.length ? list : out;
    },
    // Chat completion's new chat / new example chat / Claude prefill texts and main / post-history prompts now share
    // text completion's chat start, example separator, Start Reply With and system prompt settings.
    // - preset: FOLDED texts move to the shared settings unless default.
    // - user: states whatever the user's mode (chat or text) used to read, where it would now resolve differently
    //   (e.g. a preset's chat text switched on before a template).
    // - other places: moved if the user's mode is chat completion, else dropped.
    // Prompt `main`/`jailbreak` become markers.
    (list, where) => {
        const touches = touchesFolded(list);
        if (where.kind === 'preset') {
            const out = touches ? foldedPreset(list) : list;
            if (out !== list) note('presets: chat completion texts moved to shared settings');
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
                    if (typeof bias === 'string' && bias !== '' && bias !== value) note('user: dropped Claude prefill (Start Reply With already set)');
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
                note(`user: ${setting} set as ${chat ? 'chat' : 'text'} completion read it`);
            }
            if (Object.keys(oldTexts).length && resolveField([{ level: 'user', statements: out }], 'sysprompt/enabled', after).value !== true) {
                out = stating(out, 'sysprompt/enabled', true);
                note('user: sysprompt/enabled on (chat completion sent it)');
            }
            return JSON.stringify(out) === JSON.stringify(list) ? list : out;
        }
        for (const statement of list) {
            const name = singleOf(statement);
            if (name === undefined) continue;
            if (Object.hasOwn(FOLDED, name)) {
                out = out.filter(s => s !== statement);
                if (chat && typeof statement.value === 'string') out = stating(out, FOLDED[name].setting, statement.value);
                note(`${where.kind}: ${name} ${chat ? 'moved to shared setting' : 'dropped'}`);
            } else if (name === PROMPTS) {
                const folded = foldedPrompts(statement.value);
                if (!Object.keys(folded.texts).length) continue;
                out = stating(out, PROMPTS, folded.prompts);
                if (chat) for (const [setting, text] of Object.entries(folded.texts)) out = stating(out, setting, text);
                note(`${where.kind}: main/post-history prompts ${chat ? 'moved to system prompt' : 'made markers'}`);
            }
        }
        return out;
    },
    // `instruct/enabled` is gone; off now means the Plain template (upstream's `Name: text` lines).
    // - Was off: presets and the user switch on the Plain template instead of their instruct template, and their
    //   unused instruct values are dropped; a place that turned it off gets the Plain template's values.
    // - Was on: the place states values it read that would now resolve differently (defaults changed).
    // Templates state old defaults they relied on. With instruct off, always-add-name off -> `name_reply` off (the
    // reply was named only with it on); with instruct on it had no effect.
    (list, where) => {
        if (where.kind === 'preset') {
            const out = instructPreset(list, where);
            if (out !== list) note('presets: instruct/enabled -> Plain template, or old defaults stated');
            return out;
        }
        const instructOwn = (/** @type {Statement} */ statement) => INSTRUCT_FIELDS.includes(/** @type {string} */ (singleOf(statement)));
        if (where.kind === 'user') {
            const userOn = userResolved(where, ENABLED) === true;
            const wanted = oldInstruct(where);
            let out = derivedSequences(list.filter(statement => singleOf(statement) !== ENABLED));
            if (!userOn) {
                // Put the Plain template switch where the first template switch was.
                const switchesTemplate = (/** @type {Statement} */ statement) => statement.set === true && statement.value === true && statement.aspect.startsWith(SWITCH)
                    && isTemplate(where.presets.get(statement.aspect.slice(SWITCH.length)) ?? []);
                const at = out.filter(statement => !instructOwn(statement)).findIndex(switchesTemplate);
                out = out.filter(statement => !instructOwn(statement) && !switchesTemplate(statement));
                out.splice(Math.max(at, 0), 0, switchStatement(where.plain.key));
                note('user: instruct/enabled off -> Plain template');
            }
            const presetsNow = new Map([...where.presets].map(([key, statements]) => [key, instructPreset(statements, where)]));
            presetsNow.set(where.plain.key, where.plain.statements);
            const after = catalogOf(key => presetsNow.get(key));
            for (const name of INSTRUCT_FIELDS) {
                if (wanted[name] === undefined) continue;
                if (JSON.stringify(resolveField([{ level: 'user', statements: out }], name, after).value) === JSON.stringify(wanted[name])) continue;
                out = stating(out, name, wanted[name]);
                note(`user: ${name} set as read with instruct ${userOn ? 'on' : 'off'}`);
            }
            return JSON.stringify(out) === JSON.stringify(list) ? list : out;
        }
        const own = ownValue(list, ENABLED);
        const on = own ?? where.instructOn ?? userResolved(where, ENABLED) === true;
        const alwaysAbove = where.alwaysName ?? userResolved(where, ALWAYS_NAME);
        const alwaysName = placeValue(list, where, ALWAYS_NAME) ?? alwaysAbove;
        // Instruct off: a place's own always-add-name becomes NAME_REPLY where it differs from the parent's.
        const naming = (/** @type {Statement[]} */ out) => {
            if (on || own === false || ownValue(list, ALWAYS_NAME) === undefined || (alwaysName === false) === (alwaysAbove === false)) return out;
            note(`${where.kind}: ${ALWAYS_NAME} (instruct off) -> ${NAME_REPLY}`);
            return stating(out, NAME_REPLY, alwaysName !== false);
        };
        if (own === undefined && on) {
            // `system_same_as_user`: state the input sequences as system sequences explicitly, since a parent may set
            // system sequences.
            let out = derivedSequences(list);
            if (ownValue(list, SAME) === true) {
                const read = oldInstruct(where, true);
                for (const name of SYSTEM) out = [...out, { set: nameIs(name), aspect: VALUE, value: ownValue(list, name.replace('system_', 'input_')) ?? read[name.replace('system_', 'input_')] }];
            }
            if (out !== list) note(`${where.kind}: instruct sequences made derived`);
            return out;
        }
        if (own === undefined && !list.some(statement => instructOwn(statement) || singleOf(statement) === SAME)) return naming(list);
        let out = derivedSequences(list.filter(statement => singleOf(statement) !== ENABLED));
        if (own === true) {
            const read = oldInstruct(where, true);
            for (const name of INSTRUCT_FIELDS) if (ownValue(out, name) === undefined && read[name] !== undefined) out = [...out, { set: nameIs(name), aspect: VALUE, value: read[name] }];
            note(`${where.kind}: instruct/enabled on -> template values stated`);
        } else {
            out = out.filter(statement => !instructOwn(statement));
            if (own === false) out = [...out, ...Object.entries(plainValues(where, alwaysName)).filter(([, value]) => value !== undefined).map(([name, value]) => ({ set: nameIs(name), aspect: VALUE, value }))];
            note(`${where.kind}: ${own === false ? 'instruct/enabled off -> Plain template values' : 'dropped unused instruct values (instruct off)'}`);
        }
        return naming(out);
    },
    // ALWAYS_NAME is gone (converted to NAME_REPLY above).
    (list) => {
        const out = list.filter(statement => singleOf(statement) !== ALWAYS_NAME);
        if (out.length !== list.length) note('dropped context/always_force_name2');
        return out.length === list.length ? list : out;
    },
    // Proxy password -> its own `PROXY_KEY` secret labeled with the proxy URL; the place states it as SECRET.
    (list, where) => {
        const password = list.find(statement => PASSWORDS.includes(/** @type {string} */ (singleOf(statement))));
        if (!password) return list;
        let out = list.filter(statement => !PASSWORDS.includes(/** @type {string} */ (singleOf(statement))));
        if (typeof password.value === 'string' && password.value !== '') {
            const url = ownValue(list, PROXY_URL) ?? (where.kind === 'preset' ? undefined : userResolved(where, PROXY_URL));
            out = stating(out, SECRET, secrets.proxy(password.value, typeof url === 'string' ? url : ''));
            note(`${where.kind}: proxy password -> secret`);
        } else note(`${where.kind}: dropped empty proxy password`);
        return out;
    },
    // f318ddff6: connection = type, mode, URL, model, secret, type options.
    (list, where) => connectionNow(list, where),
    (list) => withConnectionSwitches(list),
    // 337ba42b0: logit bias list choice -> preset switch.
    (list, where) => biasSwitched(list, where.label),
    // Upstream value forms -> app forms (setting-values.mjs).
    (list, where) => valuesNow(list, where.label),
];

/** Setting name and page path. */
const PASSWORDS = ['connection/proxy/password', 'oai_settings.proxy_password'];
const PROXY_KEY = SECRET_KEYS.PROXY ?? 'api_key_proxy';

/** @type {Map<string, string>} sampler preset key -> connection preset key split off from it */
let connectionPresets = new Map();

/**
 * After each switch of a sampler preset in `connectionPresets`, inserts the switch of its connection preset, so
 * resolution is unchanged.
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
    if (more) note('connection preset switch added after sampler preset switch');
    return more ? out : list;
}

/**
 * @param {Statement[]} list
 * @param {string} label
 */
const biasSwitched = (list, label) => withBiasSwitches(list, made.biasKeyOf ?? (() => undefined), name => note(`${label}: dropped choice of unknown logit bias list ${JSON.stringify(name)}`));

/**
 * @param {Statement[]} list
 * @param {string} label
 * @returns {Statement[]}
 */
const valuesNow = (list, label) => /** @type {Statement[]} */ (withValuesNow(list, name => note(`${label.split(' ')[0]}: ${name} converted to app form`)));

/**
 * Applies the changes relevant to lists the app wrote after statement lists.
 * @param {unknown} stored
 * @param {string} label
 */
const sweptList = (stored, label) => (Array.isArray(stored) ? valuesNow(biasSwitched(withConnectionSwitches(stored), label), label) : stored);

const SAMPLER_SECTIONS = Object.freeze(['preset.openai', 'preset.textgenerationwebui', 'preset.novel', 'preset.kobold']);

/**
 * Splits connection statements off sampler presets into "<name> (Connection)[ n]" presets, one per distinct
 * connection set. Connection profiles (no sampler section) are untouched.
 * @param {any[]} entities presets
 * @param {Map<string, Statement[]>} lists converted lists by key; mutated
 */
function connectionPresetsOf(entities, lists) {
    /** @type {Map<string, string>} serialized connection set -> preset key */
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
            console.log(`  preset ${key}: "${name}" (connection from sampler preset ${entity.key})`);
        }
        lists.set(entity.key, list.filter(statement => !connection.includes(statement)));
        connectionPresets.set(entity.key, key);
        note('sampler presets: connection moved to a connection preset');
    }
}

/** Mirrors the importer's `secretKeyOf`. */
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
/** Old URL settings. */
const ADDRESSES = Object.freeze([PROXY_URL, TEXT_URL, KOBOLD_URL, 'connection/chat/custom/url', 'connection/chat/azure_openai/base_url']);
const isOldModel = (/** @type {string} */ name) => /^connection\/(chat|text)\/[^/]+\/model$/.test(name) || name === 'connection/novel/model';

/**
 * `connection/<chat|text>/<type>/<option>` -> `connection/<type>/<option>` (`custom` -> `openai_compatible`); chat
 * and text copies merge. Undefined for model/URL or options not in the schema.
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

/** @param {string} old */
const connectionNameNow = old => optionNow(old) ?? ([API, CHAT_SOURCE, TEXT_SOURCE].includes(old) ? TYPE_NOW : ADDRESSES.includes(old) ? URL_NOW : isOldModel(old) ? MODEL_NOW : old);

/**
 * Renames old connection settings in a predicate.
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
 * Type and mode from old `main_api`, chat source and text type (unset -> default), plus the old URL and model
 * setting names for that type and mode.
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
 * Converts old connection settings. A level stating API/source/type gets TYPE_NOW (and MODE_NOW when the type has
 * two modes and the inherited one differs), plus URL_NOW and MODEL_NOW from that type's old settings (default model
 * -> ''); presets only get URL/model they stated themselves. Other types' URLs and models are dropped. Options are
 * renamed by `optionNow`; if both chat and text copies exist, the active mode's wins. If the chosen secret isn't one
 * of the type's key, the level states upstream's active secret for that key, which is what was sent before.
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
        note(`${where.kind}: dropped ${name}: ${why}`);
        console.log(`  ${where.label}: dropped ${name} ${JSON.stringify(ownValue(list, name) ?? null)}: ${why}`);
    };
    if (typeStated) {
        if (!picked) drop('API and source', `no connection type for ${JSON.stringify([api, read(CHAT_SOURCE), read(TEXT_SOURCE)])}`);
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
            if (name !== picked.url && name !== picked.model) drop(name, `not for type ${picked.type}`);
        }
    } else {
        // No type: a single URL or model is taken as the connection's; several are ambiguous.
        if (addresses.length === 1) now.push([URL_NOW, singleOf(addresses[0]) === KOBOLD_URL ? kobold(addresses[0].value) : addresses[0].value]);
        else for (const statement of addresses) drop(/** @type {string} */ (singleOf(statement)), 'ambiguous URL, no type');
        if (models.length === 1) now.push([MODEL_NOW, modelNow(/** @type {string} */ (singleOf(models[0])), models[0].value)]);
        else for (const statement of models) drop(/** @type {string} */ (singleOf(statement)), 'ambiguous model, no type');
    }
    /** @type {Map<string, Statement>} by new option name */
    const options = new Map();
    for (const statement of own) {
        const name = /** @type {string} */ (singleOf(statement));
        if ([API, CHAT_SOURCE, TEXT_SOURCE].includes(name) || ADDRESSES.includes(name) || isOldModel(name)) continue;
        const option = optionNow(name);
        if (option === undefined) {
            drop(name, 'no current connection setting');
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
            note(active ? `${where.kind}: stated upstream's active secret for the type's key` : `${where.kind}: stated no secret (type's key has none active; resolved secret is another key's)`);
        } else if (!proxied && (where.kind === 'place' || where.kind === 'chat') && ownValue(out, SECRET) === undefined) {
            // A place's resolution path is only known at read time, so a place stating a type pins its secret too;
            // otherwise another place's secret (possibly for another key) could be sent.
            out = stating(out, SECRET, typeof chosen === 'string' ? chosen : '');
            note(`${where.kind}: secret pinned with the type`);
        }
    }
    note(`${where.kind}: connection settings converted`);
    return out;
}

/**
 * 'text' if the user's type has two modes and uses text completion, else 'chat'.
 * @param {Where} where
 */
function userMode(where) {
    const picked = pickedOf(userResolved(where, API), userResolved(where, CHAT_SOURCE), userResolved(where, TEXT_SOURCE));
    return picked && hasModes(picked.type) ? picked.mode : 'chat';
}

/**
 * Current user's `secrets.json` access, reset per user.
 * `activeOf(key, stated)`: undefined if `stated` is one of `key`'s secrets (it is sent as is); otherwise upstream's
 * active secret for `key`, or '' if none.
 * @type {{ proxy: (password: string, url: string) => string, activeOf: (key: string, stated: unknown) => string | undefined }}
 */
let secrets = { proxy: () => '', activeOf: () => undefined };

/**
 * @param {string} root the user's folder
 * @returns {typeof secrets}
 */
function secretsAt(root) {
    const manager = new SecretManager({ root });
    /** @type {Map<string, string>} `${url}\0${password}` -> secret id */
    const written = new Map();
    return {
        proxy: (password, url) => {
            const id = `${url}\u0000${password}`;
            if (!written.has(id)) {
                written.set(id, dry ? `(dry run: secret ${written.size + 1})` : manager.writeSecret(PROXY_KEY, password, url || 'Proxy'));
                console.log(`  secret ${written.get(id)}: proxy password for ${url || '(no proxy URL)'}`);
            }
            return /** @type {string} */ (written.get(id));
        },
        activeOf: (key, stated) => {
            const own = /** @type {Record<string, { id: string }[]>} */ (fs.existsSync(manager.filePath) ? manager.getAllSecrets() : {})[key];
            if (Array.isArray(own) && own.some(secret => secret.id === stated)) return undefined;
            // No active secret: upstream sent none, so state '' rather than let `stated` (another key's) be sent.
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
// Store access.

/** @param {{ field: number | string, text?: string, json?: string }} v */
const valueOf = v => (v.text !== undefined ? v.text : JSON.parse(/** @type {string} */ (v.json)));

/** @param {any} entity @param {string} field */
const valueAt = (entity, field) => {
    const v = entity?.values.find((/** @type {{ field: unknown }} */ value) => value.field === field);
    return v === undefined ? undefined : valueOf(v);
};

/** @param {unknown} value */
const isMap = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
/** Old place field shape: `{ overrides }`. */
const overridesOf = (/** @type {unknown} */ value) => {
    const overrides = isMap(value) ? /** @type {any} */ (value).overrides : undefined;
    return isMap(overrides) ? /** @type {Record<string, unknown>} */ (overrides) : {};
};
/** Overrides plus pre-preset `bundles`, each as `b:<section>`. */
const mapOf = (/** @type {unknown} */ value) => {
    const bundles = isMap(value) ? /** @type {any} */ (value).bundles : undefined;
    return { ...overridesOf(value), ...(isMap(bundles) ? Object.fromEntries(Object.entries(bundles).map(([section, id]) => [`${BUNDLE}${section}`, id])) : {}) };
};

/**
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

/** @type {{ user: string, session: string }} write actor, set per user */
let actor = { user: '', session: '' };

/**
 * Sets each field to its JSON value; undefined deletes the field if present.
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

/** Empty list -> undefined (field deleted). */
const held = (/** @type {Statement[]} */ list) => (list.length ? list : undefined);

/**
 * Finds the Plain template preset, or makes it from the shipped file.
 * @param {any} lib
 * @param {string} handle
 * @param {any[]} entities presets
 * @param {Map<string, Statement[]>} presets lists by key
 * @returns {Promise<Where['plain']>}
 */
async function plainPreset(lib, handle, entities, presets) {
    const had = entities.find(entity => [PLAIN_TEMPLATE, `${PLAIN_TEMPLATE} (Instruct)`].includes(String(valueAt(entity, 'name'))) && holdsSection('template.instruct', singlesIn(presets.get(entity.key) ?? [])));
    if (had) return { key: had.key, statements: presets.get(had.key) ?? [] };
    const file = JSON.parse(fs.readFileSync(path.join(ROOT, 'default', 'content', 'presets', 'instruct', `${PLAIN_TEMPLATE}.json`), 'utf8'));
    const drafts = presetsFromFiles(section => (section === 'template.instruct' ? [{ name: PLAIN_TEMPLATE, file }] : []), hint => keyOf(handle, hint), new Set(entities.map(entity => valueAt(entity, 'name')))).drafts;
    const [draft] = drafts;
    console.log(`  preset ${draft.key}: created Plain template`);
    if (!dry) await writeDrafts(lib, drafts, { actor });
    return { key: draft.key, statements: draft.values[PRESET_STATEMENTS] };
}

/**
 * `o:` fields, prefix stripped.
 * @param {any} entity
 * @returns {Record<string, unknown>}
 */
const oFields = entity => Object.fromEntries(entity.values
    .filter((/** @type {{ field: unknown }} */ v) => typeof v.field === 'string' && v.field.startsWith(OVERRIDE))
    .map((/** @type {any} */ v) => [v.field.slice(OVERRIDE.length), valueOf(v)]));

/**
 * `b:` fields, full names.
 * @param {any} entity
 * @returns {Record<string, unknown>}
 */
const bFields = entity => Object.fromEntries(entity.values
    .filter((/** @type {{ field: unknown }} */ v) => typeof v.field === 'string' && v.field.startsWith(BUNDLE))
    .map((/** @type {any} */ v) => [v.field, valueOf(v)]));

/**
 * @param {any} store `{ lib, chats }`
 * @param {string} handle
 */
async function convertStore(store, handle) {
    const { lib } = store;
    actor = { user: handle, session: CONVERTER_SESSION };
    made = { handle, taken: new Set(), keys: new Map(), drafts: [], kobold: new Map() };
    secrets = secretsAt(path.join(/** @type {string} */ (dataRoot), handle));
    [converterSession] = await lib.store.chatQuery('ids', { space: SPACE.session, keys: [CONVERTER_SESSION] });

    // Presets first: the user map resolves through them.
    /** @type {any[]} */
    const presetEntities = [];
    for await (const preset of entitiesOf(lib, TYPE.preset)) presetEntities.push(preset);
    for (const preset of presetEntities) made.taken.add(String(valueAt(preset, 'name') ?? preset.key));
    made.names = new Map(presetEntities.map(preset => [String(valueAt(preset, 'name') ?? preset.key), preset.key]));
    made.former = await formerRecords(lib, entitiesOf);
    /** @type {Map<string, Statement[]>} by key, before CHANGES */
    const presets = new Map();
    made.presets = presets;
    connectionPresets = new Map();
    /** @type {Set<string>} keys of presets with old-format data */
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
        // KoboldAI presets state KOBOLD_GUI off, as a file import does.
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
        // `presetsFromFiles` suffixes " (KoboldAI)" on names shared with other kinds; also map the bare name.
        const plain = name.replace(/ \(KoboldAI\)( \d+)?$/, '');
        if (plain !== name && !made.kobold.has(plain)) made.kobold.set(plain, preset.key);
    }

    // Bias preset keys must exist before any list choosing a bias list is converted.
    const lists = await biasLists(lib, entitiesOf, presets);
    const biasKeyed = biasKeys(lists, handle);
    made.biasKeyOf = biasKeyOf(biasKeyed, presets, made.names);

    // User map, overlaid by the newer list.
    const userEntity = await lib.entity(TYPE.user, handle);
    const userRecovered = userEntity ? await recoveredOFields(lib, userEntity, SETTINGS_FIELD) : {};
    if (Object.keys(userRecovered).length) console.log(`  user ${handle}: recovered from history ${Object.keys(userRecovered).join(', ')}`);
    const userOld = userEntity ? { ...userRecovered, ...oFields(userEntity), ...bFields(userEntity) } : {};
    // Handled by `lastOpened` together with its old record.
    const formerLastOpened = userOld[LAST_EDITOR_BOOK];
    const userSince = listNow(/** @type {Statement[]} */ (valueAt(userEntity, SETTINGS_FIELD) ?? []), `user ${handle}`);
    let user = userSince;
    if (Object.keys(userOld).length) {
        /** @type {Record<string, string>} */
        let urls = {};
        const listed = statementsOf({ ...userOld, [LAST_EDITOR_BOOK]: undefined }, { label: `user ${handle}`, servers: found => ((urls = found), []) });
        // Active backend's server switch first, matching import order.
        const own = [...(Object.keys(urls).length ? userServers(urls, userOld) : []), ...listed];
        // Recovered values given by a preset are dropped but still displace saved defaults (`sinceRecovered`).
        user = behind(withoutGiven(own, presets, `user ${handle}`), Object.keys(userRecovered).length ? sinceRecovered(own, userSince) : userSince);
    }

    // Settings kept for characters and groups not in the library.
    const orphans = /** @type {any[] | undefined} */ (valueAt(userEntity, ORPHANS));
    const oldOrphans = Array.isArray(orphans) && orphans.some(orphan => isMap(orphan?.says?.settings) && !Array.isArray(orphan.says.settings.statements));

    /** @type {Where['plain'] | null} */
    let plain = null;
    const plainNeeded = async () => (plain ??= await plainPreset(lib, handle, presetEntities, presets));
    const where = async (/** @type {Where['kind']} */ kind, /** @type {string} */ label, /** @type {Partial<Where>} */ above = {}) => /** @type {Where} */ ({ kind, label, user, presets, plain: await plainNeeded(), ...above });

    // Convert presets before places, which need the connection presets split off them.
    /** @type {Map<string, Statement[]>} */
    const presetsNow = new Map();
    for (const preset of presetEntities) {
        if (oldPresets.has(preset.key)) presetsNow.set(preset.key, converted(/** @type {Statement[]} */ (presets.get(preset.key)), await where('preset', `preset ${preset.key}`)));
    }
    connectionPresetsOf(presetEntities, presetsNow);

    // Places: tabs, devices, worlds, characters, groups, then bookmarks.
    /** By avatar. @type {Map<string, { tab: string, version: bigint, value: unknown }[]>} */
    const shown = new Map();
    /** @type {Map<string, Statement[]>} converted character lists by avatar, for `convertGreetings` */
    const characters = new Map();
    /** @type {Map<number, Set<string>>} type -> ids of characters/groups with converted settings */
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
            if (recovered) console.log(`  ${label}: map recovered from history`);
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
            if (recovered) console.log(`  ${label}: map recovered from history`);
            const old = statementsOf(recovered ?? mapOf(stored), { label });
            changes.push([field, held(converted(recovered ? recoveredBehind(old, listNow(Array.isArray(stored) ? stored : [], label)) : old, await where('place', label)))]);
        }
        await write(lib, marks, changes, `bookmarks of tree ${marks.key}`);
    }

    await convertChats(store, where);

    // User and preset lists last: places above were resolved against their old-format state.
    const biasDrafts = biasPresetsOf(lists, biasKeyed, { presets, names: /** @type {Map<string, string>} */ (made.names), taken: made.taken });
    for (const draft of biasDrafts) console.log(`  preset ${draft.key}: "${draft.values.name}" (logit bias list${lists.find(list => biasKeyed.get(list.name) === draft.key)?.recovered ? ', recovered from history' : ''})`);
    made.drafts.push(...biasDrafts);
    if (!dry && made.drafts.length) await writeDrafts(lib, made.drafts, { actor });
    /** @type {Map<string, Statement[]>} written lists by key */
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
        console.log(`  deleted logit bias lists (now presets): ${lists.filter(list => list.ids.length).map(list => JSON.stringify(list.name)).join(', ')}`);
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
        // Recover a bias list choice deleted by a page save after 337ba42b0.
        const back = Array.isArray(list) ? await deletedSelection(lib, userEntity.id, SETTINGS_FIELD, list, presetsWritten) : undefined;
        if (back) {
            console.log(`  ${label}: recovered logit bias choice ${JSON.stringify(back.statement.value)} from history`);
            list = biasSwitched(putBack(list, back), label);
        }
        // Upstream used "Default (none)" where nothing chose a list.
        const fallback = lists.length && !givesBias(list, presetsWritten) ? made.biasKeyOf?.(DEFAULT_LIST) : undefined;
        if (fallback !== undefined) {
            console.log(`  ${label}: switched on logit bias preset ${fallback} ("${DEFAULT_LIST}")`);
            list = [...list, switchStatement(fallback)];
        }
        const opened = await lastOpened(lib, userEntity.id, list, formerLastOpened);
        if (opened) {
            if (opened.list !== list) console.log(`  ${label}: world_info/last_opened = ${JSON.stringify(opened.key)}`);
            if (opened.clear) console.log(`  ${label}: cleared old last-opened book record`);
            list = opened.list;
        }
        if (Object.keys(userOld).length) changes.push([SETTINGS_FIELD, held(list)]);
        else if (JSON.stringify(list) !== JSON.stringify(stored ?? [])) changes.push([SETTINGS_FIELD, held(list)]);
        if (oldOrphans) {
            const next = structuredClone(orphans);
            for (const orphan of next ?? []) {
                const settings = orphan?.says?.settings;
                if (!isMap(settings) || Array.isArray(settings.statements)) continue;
                const label = `orphan settings ${orphan.key}`;
                orphan.says.settings = { statements: converted(statementsOf(mapOf(settings), { label }), await where('place', label)) };
            }
            changes.push([ORPHANS, next]);
        } else if (Array.isArray(orphans)) {
            let more = false;
            const next = orphans.map(orphan => {
                const statements = orphan?.says?.settings?.statements;
                const swept = sweptList(statements, `orphan settings ${orphan?.key}`);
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
 * Adds characters/groups with converted settings to the user's `USER_LISTS`. Only listed owners are read, and app
 * saves after statement lists (which didn't read old maps) dropped them.
 * @param {any} lib
 * @param {string} handle
 * @param {Map<number, Set<string>>} owners type -> ids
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
    console.log(`  user ${handle}: added to character/group lists: ${added.join(', ')}`);
    if (dry) return;
    /** @type {object[]} */
    const records = [];
    records.push(...valueRecords(user.id, user, { values, lists }, historyWrites(await lib.stamper(actor, records))));
    await lib.store.commit(records);
}

/**
 * Moves `view/greeting/<avatar>` from tabs to `greeting` at the character. The most recently changed tab wins and
 * becomes the value's `session`.
 * @param {any} lib
 * @param {Map<string, { tab: string, version: bigint, value: unknown }[]>} shown
 * @param {Map<string, Statement[]>} characters converted lists by avatar
 */
async function convertGreetings(lib, shown, characters) {
    for (const [avatar, tabs] of shown) {
        const character = await lib.entity(TYPE.character, avatar);
        if (!character) {
            note('dropped view/greeting for character not in library');
            continue;
        }
        const last = tabs.reduce((a, b) => (b.version > a.version ? b : a));
        const value = /** @type {any} */ (last.value);
        if (!value || !Number.isInteger(value.id) || !Number.isSafeInteger(value.order)) continue;
        if (new Set(tabs.map(t => JSON.stringify(/** @type {any} */ (t.value)?.id))).size > 1) console.warn(`  character ${avatar}: tabs disagree on greeting; kept tab ${last.tab} (latest)`);
        const had = characters.get(avatar) ?? [];
        if (singlesOf({ statements: had })[GREETING] !== undefined) continue;
        const statements = changed(had, { put: [{ set: nameIs(GREETING), aspect: VALUE, value: { id: value.id, order: value.order, session: last.tab } }] });
        await write(lib, character, [[PLACE_FIELD, statements]], `character ${avatar} greeting`);
    }
}

/**
 * Old and current statement keys from chat state.
 * @param {{ field: string, json: string }[]} state
 * @returns {Map<string, unknown>}
 */
const stateMap = state => new Map(state.filter(e => e.field.startsWith(CHAT_SETTING) || e.field.startsWith(CHAT_STATEMENTS) || e.field.startsWith(CHAT_CHOICE)).map(e => [e.field, JSON.parse(e.json)]));

/**
 * Converts old chat keys (`chatListOf`) at the root -> `stmt:settings` and at messages -> `stmt:settings:<message>`,
 * overlaid by newer lists. Old keys are unset at the root and reverted at messages.
 * @param {any} store `{ lib, chats }`
 * @param {(kind: Where['kind'], label: string, above?: Partial<Where>) => Promise<Where>} where
 */
async function convertChats(store, where) {
    const { lib, chats } = store;
    const isOld = (/** @type {unknown} */ key) => typeof key === 'string' && (key.startsWith(CHAT_SETTING) || key.startsWith(CHAT_CHOICE));
    /** Setting name, or `b:<section>` for a choice. */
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
            // BFS over messages, carrying inherited instruct/enabled and always-add-name.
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
                        else note('dropped chat message revert of an inherited key (not expressible as statements)');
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
                console.log(`  ${label}${at === null ? ' root' : ` message ${key}`}: ${list.length} statements at ${field}${taken.length ? `, removed ${taken.join(', ')}` : ''}`);
                if (dry) continue;
                const set = list.length ? { [field]: list } : {};
                const unset = [...(at === null ? taken : []), ...(list.length ? [] : [field])];
                const done = await chats.mergeMetadata({ tree, at: key, set, unset, actor: { user: actor.user, session: null } });
                if (!done.ok) throw new Error(`${label}: conversion failed: ${done.reason}`);
                if (key !== null && taken.length) {
                    const reverted = await chats.revertStatements({ tree, at: key, keys: taken, actor: { user: actor.user, session: null } });
                    if (!reverted.ok) throw new Error(`${label}: revert failed: ${reverted.reason}`);
                }
            }
        }
    }
}

const CONVERTER_SESSION = 'convert-settings-statements';

setStoreEngine(() => loadEngine().binding);
const handles = (args.user ? [args.user] : fs.readdirSync(dataRoot, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name))
    .filter(handle => fs.existsSync(path.join(dataRoot, handle, STORE_DIR)))
    .sort();
if (!handles.length) {
    console.error(`no user folder with ${STORE_DIR}/ under ${dataRoot}`);
    process.exit(1);
}
const holders = processesHolding(handles.map(handle => fs.realpathSync(path.join(dataRoot, handle, STORE_DIR))));
if (holders?.length) {
    console.error(`cannot open stores: held by ${holders.join(', ')}; stop the server first`);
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
