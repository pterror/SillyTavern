import {
    generateRaw,
    saveSettingsDebounced,
} from '../script.js';
import { event_types, eventSource } from './events.js';

import { bindChosenSecret } from './secrets.js';
import { textgenerationwebui_settings } from './textgen-settings.js';

import {
    download,
    getSortableDelay,
    parseJsonFile,
    resetScrollHeight,
    uuidv4,
} from './utils.js';
import { callGenericPopup, Popup, POPUP_TYPE } from './popup.js';
import { t } from './i18n.js';
import { main_api } from './generation-params.js';
import { SERVER_OWNED, newUi, newUiStarted } from './new-ui-page.js';
import { strictContainer } from './strict-settings.js';
import { CHAT_LOGIT_BIAS, CONNECTION_MODEL } from './settings.js';
import { PAGE_PATHS } from './upstream-paths.js';
import {
    openrouter_website_model,
    chat_completion_sources,
    custom_prompt_post_processing_types,
    default_settings,
    migrateChatCompletionSettings,
    settingsToUpdate,
} from './chat-completion-defaults.js';

export { chat_completion_sources, oai_settings, loadOpenAISettings };


let model_list = [];


const oai_settings = strictContainer('oai_settings', structuredClone(default_settings));


/**
 * @param {ChatCompletionSettings} settings
 * @returns {string}
 */
export function getChatCompletionModel(settings = null) {
    settings = settings ?? oai_settings;
    const source = settings.chat_completion_source;
    switch (source) {
        case chat_completion_sources.CLAUDE:
            return settings.claude_model;
        case chat_completion_sources.OPENAI:
            return settings.openai_model;
        case chat_completion_sources.MAKERSUITE:
            return settings.google_model;
        case chat_completion_sources.VERTEXAI:
            return settings.vertexai_model;
        case chat_completion_sources.OPENROUTER:
            return settings.openrouter_model !== openrouter_website_model ? settings.openrouter_model : null;
        case chat_completion_sources.AI21:
            return settings.ai21_model;
        case chat_completion_sources.MISTRALAI:
            return settings.mistralai_model;
        case chat_completion_sources.CUSTOM:
            return settings.custom_model;
        case chat_completion_sources.COHERE:
            return settings.cohere_model;
        case chat_completion_sources.PERPLEXITY:
            return settings.perplexity_model;
        case chat_completion_sources.GROQ:
            return settings.groq_model;
        case chat_completion_sources.SILICONFLOW:
            return settings.siliconflow_model;
        case chat_completion_sources.MINIMAX:
            return settings.minimax_model;
        case chat_completion_sources.ELECTRONHUB:
            return settings.electronhub_model;
        case chat_completion_sources.CHUTES:
            return settings.chutes_model;
        case chat_completion_sources.NANOGPT:
            return settings.nanogpt_model;
        case chat_completion_sources.DEEPSEEK:
            return settings.deepseek_model;
        case chat_completion_sources.AIMLAPI:
            return settings.aimlapi_model;
        case chat_completion_sources.XAI:
            return settings.xai_model;
        case chat_completion_sources.POLLINATIONS:
            return settings.pollinations_model;
        case chat_completion_sources.COMETAPI:
            return settings.cometapi_model;
        case chat_completion_sources.MOONSHOT:
            return settings.moonshot_model;
        case chat_completion_sources.FIREWORKS:
            return settings.fireworks_model;
        case chat_completion_sources.AZURE_OPENAI:
            return settings.azure_openai_model;
        case chat_completion_sources.ZAI:
            return settings.zai_model;
        case chat_completion_sources.WORKERS_AI:
            return settings.workers_ai_model;
        default:
            console.error(`Unknown chat completion source: ${source}`);
            return '';
    }
}

function calculateOpenRouterCost() {
    if (oai_settings.chat_completion_source !== chat_completion_sources.OPENROUTER) {
        return;
    }

    let cost = 'Unknown';
    const model = model_list.find(x => x.id === oai_settings.openrouter_model);

    if (model?.pricing) {
        const completionCost = Number(model.pricing.completion);
        const promptCost = Number(model.pricing.prompt);
        const completionTokens = oai_settings.openai_max_tokens;
        const promptTokens = (oai_settings.openai_max_context - completionTokens);
        const totalCost = (completionCost * completionTokens) + (promptCost * promptTokens);
        if (!isNaN(totalCost)) {
            cost = '$' + totalCost.toFixed(3);
        }
    }

    if (oai_settings.enable_web_search) {
        const webSearchCost = (0.02).toFixed(2);
        cost = t`${cost} + $${webSearchCost}`;
    }

    $('#openrouter_max_prompt_cost').text(cost);
}

function calculateElectronHubCost() {
    if (oai_settings.chat_completion_source !== chat_completion_sources.ELECTRONHUB) {
        return;
    }

    let cost = 'Unknown';
    const model = model_list.find(x => x.id === oai_settings.electronhub_model);

    if (model?.pricing) {
        const outputCost = Number(model.pricing.output / 1000000);
        const inputCost = Number(model.pricing.input / 1000000);
        const outputTokens = oai_settings.openai_max_tokens;
        const inputTokens = (oai_settings.openai_max_context - outputTokens);
        const totalCost = (outputCost * outputTokens) + (inputCost * inputTokens);
        if (!isNaN(totalCost)) {
            cost = '$' + totalCost.toFixed(4);
        }
    }

    $('#electronhub_max_prompt_cost').text(cost);
}

function calculateChutesCost() {
    if (oai_settings.chat_completion_source !== chat_completion_sources.CHUTES) {
        return;
    }

    let cost = 'Unknown';
    const model = model_list.find(x => x.id === oai_settings.chutes_model);

    if (model?.pricing) {
        const outputPrice = model.pricing?.output;
        const inputPrice = model.pricing?.input;

        if (outputPrice !== undefined && inputPrice !== undefined) {
            const outputCost = Number(outputPrice / 1000000);
            const inputCost = Number(inputPrice / 1000000);
            const outputTokens = oai_settings.openai_max_tokens;
            const inputTokens = (oai_settings.openai_max_context - outputTokens);
            const totalCost = (outputCost * outputTokens) + (inputCost * inputTokens);
            if (!isNaN(totalCost)) {
                cost = '$' + totalCost.toFixed(4);
            }
        }
    }

    $('#chutes_max_prompt_cost').text(cost);
}

function saveModelList(data) {
    model_list = data.map((model) => ({ ...model }));
}

/**
 * Updates the setting's control, if any, without firing its handlers.
 * @param {string} key `oai_settings` key
 */
function showControlOf(key) {
    const settingToUpdate = Object.values(settingsToUpdate).find(([_, k]) => k === key);
    if (!settingToUpdate) return;
    const [selector] = settingToUpdate;
    const $element = $(selector);
    if ($element.length === 0) return;
    if ($element.is('input[type="checkbox"]')) {
        $element.prop('checked', oai_settings[key]);
    } else if ($element.is('select')) {
        $element.val(oai_settings[key]);
        $element.find(`option[value="${CSS.escape(oai_settings[key])}"]`).prop('selected', true);
    } else {
        $element.val(oai_settings[key]);
        if ($element.is('input[type="range"]')) {
            const id = $element.attr('id');
            const $counter = $(`input[type="number"][data-for="${id}"]`);
            if ($counter.length > 0) {
                $counter.val(Number(oai_settings[key]));
            }
        }
    }
}

/** Presets whose only setting is `CHAT_LOGIT_BIAS`. */
function biasPresets() {
    return newUi().presets.all().filter(preset => Object.keys(preset.settings).length === 1 && Object.hasOwn(preset.settings, CHAT_LOGIT_BIAS.name));
}

/**
 * Name of the effective logit bias preset, or null if none is on. Levels are ordered broadest first, so the last one
 * switched on wins.
 */
function biasPresetOn() {
    const names = new Set(biasPresets().map(preset => preset.name));
    const on = (newUi().settings.shown()?.levels ?? []).filter(present => present.on === true && names.has(present.name ?? ''));
    return on.at(-1)?.name ?? null;
}

/**
 * Preset shown in the logit bias editor. Edits mutate `entries` and are saved by `storeBiasSoon`.
 * @type {{ name: string | null, entries: { id?: string, text: string, value: number }[] }}
 */
let shownBias = { name: null, entries: [] };
/** @type {typeof shownBias | null} pending save */
let unstoredBias = null;
let storeBiasTimer;

function storeBiasSoon() {
    unstoredBias = shownBias;
    clearTimeout(storeBiasTimer);
    storeBiasTimer = setTimeout(storeBias, 500);
}

async function storeBias() {
    clearTimeout(storeBiasTimer);
    const bias = unstoredBias;
    unstoredBias = null;
    if (bias === null || bias.name === null) return;
    try {
        await newUi().presets.put(bias.name, { [CHAT_LOGIT_BIAS.name]: structuredClone(bias.entries) }, true);
    } catch (error) {
        toastr.error(String(error instanceof Error ? error.message : error), t`The logit bias wasn't saved`);
    }
}

/**
 * @param {string | null} name
 * @param {unknown} entries
 */
function showBiasEntries(name, entries) {
    // Preset settings are reactive proxies, which structuredClone rejects.
    shownBias = { name, entries: Array.isArray(entries) ? JSON.parse(JSON.stringify(entries)) : [] };
    const list = $('.openai_logit_bias_list');
    list.empty();
    for (const entry of shownBias.entries) {
        if (entry) createLogitBiasListItem(entry);
    }
    if (list.sortable('instance') !== undefined) {
        list.sortable('destroy');
    }
    const shown = shownBias;
    list.sortable({
        delay: getSortableDelay(),
        handle: '.drag-handle',
        stop: function () {
            const order = [];
            list.children().each(function () {
                order.unshift($(this).data('id'));
            });
            shown.entries.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
            storeBiasSoon();
        },
    });
}

/** Fills the preset dropdown, selects the effective preset and shows its entries. */
function showBiasPresets() {
    if (!newUiStarted()) return;
    const presets = biasPresets();
    const on = biasPresetOn();
    const select = $('#openai_logit_bias_preset').empty();
    if (on === null) {
        const none = document.createElement('option');
        none.innerText = t`None`;
        none.value = '';
        none.selected = true;
        none.disabled = true;
        select.append(none);
    }
    for (const preset of presets) {
        const option = document.createElement('option');
        option.innerText = preset.name;
        option.value = preset.name;
        option.selected = preset.name === on;
        select.append(option);
    }
    // Keep showing unsaved edits rather than the stored entries.
    if (unstoredBias !== null && unstoredBias.name === on) return;
    const entries = presets.find(preset => preset.name === on)?.settings[CHAT_LOGIT_BIAS.name] ?? [];
    if (shownBias.name === on && JSON.stringify(shownBias.entries) === JSON.stringify(entries)) return;
    showBiasEntries(on, entries);
}

/**
 * Applies server-resolved chat completion settings (e.g. after a preset is switched on or off) without firing save
 * handlers, then emits `OAI_PRESET_CHANGED_AFTER` with the changed keys.
 * @param {Record<string, any>} values changed settings by `oai_settings` key, excluding connection settings
 */
export async function chatCompletionFromServer(values) {
    for (const [key, value] of Object.entries(values)) {
        // Server-owned settings are shown from the view; assigning them here would write them back.
        if (SERVER_OWNED.has(`oai_settings.${key}`) && newUiStarted()) continue;
        oai_settings[key] = value;
        showControlOf(key);
    }
    if ('logit_bias' in values) showBiasPresets();
    await eventSource.emit(event_types.OAI_PRESET_CHANGED_AFTER, { keys: Object.keys(values) });
}

/**
 * @param {ChatCompletionSettings} settings
 */
function loadOpenAISettings(settings) {
    migrateChatCompletionSettings(settings);

    for (const key of Object.keys(default_settings)) {
        if (SERVER_OWNED.has(`oai_settings.${key}`)) {
            if (!newUiStarted()) oai_settings[key] = settings[key] ?? default_settings[key];
            continue;
        }
        oai_settings[key] = settings[key] ?? default_settings[key];
        showControlOf(key);
    }

    showBiasPresets();
}

/**
 * Gives the drawer what the server's status check (`settings.live`) of a chat completion source answered: its model
 * list.
 * @param {any} body the chat completion status route's
 */
export function applyChatCompletionStatus(body) {
    if (Array.isArray(body?.data)) saveModelList(body.data);
    updateFeatureSupportFlags();
}

/**
 * Saves pending edits, switches preset `name` on and shows `entries`.
 * @param {string} name
 * @param {unknown} entries
 */
async function switchBiasPresetOn(name, entries) {
    await storeBias();
    try {
        await newUi().presets.switchOn(name, { show: true });
    } catch (error) {
        toastr.error(String(error instanceof Error ? error.message : error), t`The logit bias preset wasn't switched on`);
        showBiasPresets();
        return;
    }
    showBiasEntries(name, entries);
    $('#openai_logit_bias_preset').val(name);
}

async function onLogitBiasPresetChange() {
    const name = String($('#openai_logit_bias_preset').val() ?? '');
    if (name === '' || name === shownBias.name) return;
    const preset = biasPresets().find(each => each.name === name);
    if (!preset) return;
    await switchBiasPresetOn(name, preset.settings[CHAT_LOGIT_BIAS.name]);
}

function createNewLogitBiasEntry() {
    if (shownBias.name === null) {
        toastr.warning(t`Choose or create a logit bias preset first.`);
        return;
    }
    const entry = { id: uuidv4(), text: '', value: 0 };
    shownBias.entries.push(entry);
    createLogitBiasListItem(entry);
    storeBiasSoon();
}

function createLogitBiasListItem(entry) {
    if (!entry.id) {
        entry.id = uuidv4();
    }
    const id = entry.id;
    const template = $('#openai_logit_bias_template .openai_logit_bias_form').clone();
    template.data('id', id);
    template.find('.openai_logit_bias_text').val(entry.text).on('input', function () {
        entry.text = String($(this).val());
        storeBiasSoon();
    });
    template.find('.openai_logit_bias_value').val(entry.value).on('input', function () {
        const min = Number($(this).attr('min'));
        const max = Number($(this).attr('max'));
        let value = Number($(this).val());

        if (value < min) {
            $(this).val(min);
            value = min;
        }

        if (value > max) {
            $(this).val(max);
            value = max;
        }

        entry.value = value;
        storeBiasSoon();
    });
    const shown = shownBias;
    template.find('.openai_logit_bias_remove').on('click', function () {
        $(this).closest('.openai_logit_bias_form').remove();
        const index = shown.entries.findIndex(item => item.id === id);
        if (index >= 0) {
            shown.entries.splice(index, 1);
        }
        storeBiasSoon();
    });
    $('.openai_logit_bias_list').prepend(template);
}

/**
 * Creates logit bias preset `name` from `entries` and switches it on.
 * @param {string} name
 * @param {unknown[]} entries
 */
async function addBiasPreset(name, entries) {
    if (newUi().presets.all().some(preset => preset.name === name)) {
        toastr.error(t`Preset name should be unique.`);
        return;
    }
    await storeBias();
    try {
        await newUi().presets.put(name, { [CHAT_LOGIT_BIAS.name]: entries }, false);
    } catch (error) {
        toastr.error(String(error instanceof Error ? error.message : error), t`The logit bias preset wasn't made`);
        return;
    }
    await switchBiasPresetOn(name, entries);
}

async function createNewLogitBiasPreset() {
    const name = await Popup.show.input(t`Preset name:`, null);
    if (!name) {
        return;
    }
    await addBiasPreset(name, []);
}

function onLogitBiasPresetImportClick() {
    $('#openai_logit_bias_import_file').trigger('click');
}

async function onLogitBiasPresetImportFileChange(e) {
    const file = e.target.files[0];

    if (!file || file.type !== 'application/json') {
        return;
    }

    const name = file.name.replace(/\.[^/.]+$/, '');
    const importedFile = await parseJsonFile(file);
    e.target.value = '';

    if (!Array.isArray(importedFile)) {
        toastr.error(t`Invalid logit bias preset file.`);
        return;
    }

    const validEntries = [];

    for (const entry of importedFile) {
        if (typeof entry == 'object' && entry !== null) {
            if (Object.hasOwn(entry, 'text') &&
                Object.hasOwn(entry, 'value')) {
                if (!entry.id) {
                    entry.id = uuidv4();
                }
                validEntries.push(entry);
            }
        }
    }

    await addBiasPreset(name, validEntries);
}

async function onLogitBiasPresetExportClick() {
    if (shownBias.name === null) {
        return;
    }
    await storeBias();
    const presetJsonString = JSON.stringify(shownBias.entries, null, 4);
    const presetFileName = `${shownBias.name}.json`;
    download(presetJsonString, presetFileName, 'application/json');
}

async function onLogitBiasPresetDeleteClick() {
    const name = shownBias.name;
    if (name === null) {
        return;
    }
    const value = await callGenericPopup(t`Delete the preset?`, POPUP_TYPE.CONFIRM);

    if (!value) {
        return;
    }

    clearTimeout(storeBiasTimer);
    unstoredBias = null;
    try {
        await newUi().presets.remove(name);
    } catch (error) {
        toastr.error(String(error instanceof Error ? error.message : error), t`The logit bias preset wasn't deleted`);
        return;
    }
    shownBias = { name: null, entries: [] };
    showBiasPresets();
}

export async function testApiConnection() {
    try {
        const reply = await generateRaw('Hi');
        console.log(reply);
        toastr.success(t`API connection successful!`);
    } catch (err) {
        toastr.error(t`Could not get a reply from API. Check your connection settings / API key and try again.`);
    }
}

/**
 * @returns {boolean}
 */
function isImageInliningSupported() {
    if (main_api !== 'openai') {
        return false;
    }

    if (!oai_settings.media_inlining) {
        return false;
    }

    const visionSupportedModels = [
        'chatgpt-4o-latest',
        'gpt-4-turbo',
        'gpt-4-vision',
        'gpt-4.1',
        'gpt-4.5-preview',
        'gpt-4o',
        'gpt-6.1-sol',
        'gpt-6.1-terra',
        'gpt-6-astra',
        'gpt-6-sol',
        'gpt-6-luna',
        'gpt-5',
        'o1',
        'o3',
        'o4-mini',
        'claude-3',
        'claude-fable',
        'claude-opus-4',
        'claude-opus-5',
        'claude-sonnet-4',
        'claude-sonnet-5',
        'claude-haiku-4',
        'claude-haiku-5',
        'c4ai-aya-vision',
        'command-a-vision',
        'gemini-2.0',
        'gemini-2.5',
        'gemini-3',
        'gemini-exp-1206',
        'learnlm',
        'gemini-robotics',
        'gemma-3-27b',
        'gemma-3-12b',
        'gemma-3-4b',
        'gemma-4',
        'mistral-small-2503',
        'mistral-small-2506',
        'mistral-small-latest',
        'mistral-medium-latest',
        'mistral-medium-2505',
        'mistral-medium-2508',
        'pixtral',
        'grok-4',
        'grok-2-vision',
        'moonshot-v1-8k-vision-preview',
        'moonshot-v1-32k-vision-preview',
        'moonshot-v1-128k-vision-preview',
        'kimi-k2.5',
        'kimi-latest',
        'deepseek-flash',
        'deepseek-v4-flash',
        'glm-4.5v',
        'glm-4.6v',
        'glm-5v-turbo',
        'autoglm-phone',
        'Qwen/Qwen3-VL-32B-Instruct',
        'Qwen/Qwen3-VL-8B-Instruct',
        'Qwen/Qwen3-VL-235B-A22B-Instruct',
        'Qwen/Qwen3-VL-30B-A3B-Instruct',
        'zai-org/GLM-4.5V',
    ];

    switch (oai_settings.chat_completion_source) {
        case chat_completion_sources.OPENAI:
        case chat_completion_sources.AZURE_OPENAI: {
            const modelToCheck = oai_settings.chat_completion_source === chat_completion_sources.AZURE_OPENAI
                ? oai_settings.azure_openai_model
                : oai_settings.openai_model;
            return visionSupportedModels.some(model =>
                modelToCheck.includes(model)
                && ['gpt-4-turbo-preview', 'o1-mini', 'o3-mini'].some(x => !modelToCheck.includes(x)),
            );
        }
        case chat_completion_sources.MAKERSUITE:
            return visionSupportedModels.some(model => oai_settings.google_model.includes(model));
        case chat_completion_sources.VERTEXAI:
            return visionSupportedModels.some(model => oai_settings.vertexai_model.includes(model));
        case chat_completion_sources.CLAUDE:
            return visionSupportedModels.some(model => oai_settings.claude_model.includes(model));
        case chat_completion_sources.OPENROUTER:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.openrouter_model)?.architecture?.input_modalities?.includes('image'));
        case chat_completion_sources.CUSTOM:
            return true;
        case chat_completion_sources.MISTRALAI:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.mistralai_model)?.capabilities?.vision);
        case chat_completion_sources.COHERE:
            return visionSupportedModels.some(model => oai_settings.cohere_model.includes(model));
        case chat_completion_sources.XAI:
            return visionSupportedModels.some(model => oai_settings.xai_model.includes(model));
        case chat_completion_sources.AIMLAPI:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.aimlapi_model)?.features?.includes('openai/chat-completion.vision'));
        case chat_completion_sources.CHUTES:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.chutes_model)?.input_modalities?.includes('image'));
        case chat_completion_sources.ELECTRONHUB:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.electronhub_model)?.metadata?.vision);
        case chat_completion_sources.POLLINATIONS:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.pollinations_model)?.input_modalities?.includes('image'));
        case chat_completion_sources.COMETAPI:
            return true;
        case chat_completion_sources.MOONSHOT:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.moonshot_model)?.supports_image_in);
        case chat_completion_sources.NANOGPT:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.nanogpt_model)?.capabilities?.vision);
        case chat_completion_sources.ZAI:
            return visionSupportedModels.some(model => oai_settings.zai_model.includes(model));
        case chat_completion_sources.SILICONFLOW:
            return visionSupportedModels.some(model => oai_settings.siliconflow_model.includes(model));
        case chat_completion_sources.DEEPSEEK:
            return visionSupportedModels.some(model => oai_settings.deepseek_model.includes(model));
        case chat_completion_sources.WORKERS_AI: {
            const waiModel = Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.workers_ai_model);
            return Boolean(waiModel && Array.isArray(waiModel.properties) && waiModel.properties.some(p => p.property_id === 'vision' && p.value === 'true'));
        }
        case chat_completion_sources.FIREWORKS:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.fireworks_model)?.supports_image_input);
        default:
            return false;
    }
}

/**
 * @returns {boolean}
 */
function isVideoInliningSupported() {
    if (main_api !== 'openai') {
        return false;
    }

    if (!oai_settings.media_inlining) {
        return false;
    }

    const videoSupportedModels = [
        'gemini-2.0',
        'gemini-2.5',
        'gemini-exp-1206',
        'gemini-3',
        'gemma-4',
        'glm-4.5v',
        'glm-4.6v',
        'glm-5v-turbo',
    ];

    switch (oai_settings.chat_completion_source) {
        case chat_completion_sources.MAKERSUITE:
            return videoSupportedModels.some(model => oai_settings.google_model.includes(model));
        case chat_completion_sources.VERTEXAI:
            return videoSupportedModels.some(model => oai_settings.vertexai_model.includes(model));
        case chat_completion_sources.OPENROUTER:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.openrouter_model)?.architecture?.input_modalities?.includes('video'));
        case chat_completion_sources.ZAI:
            return videoSupportedModels.some(model => oai_settings.zai_model.includes(model));
        default:
            return false;
    }
}

/**
 * @returns {boolean}
 */
function isAudioInliningSupported() {
    if (main_api !== 'openai') {
        return false;
    }

    if (!oai_settings.media_inlining) {
        return false;
    }

    const audioSupportedModels = [
        'gemini-2.0',
        'gemini-2.5',
        'gemini-3',
        'gemini-exp-1206',
        'gpt-4o-audio',
        'gpt-4o-realtime',
        'gpt-4o-mini-audio',
        'gpt-4o-mini-realtime',
        'gpt-audio',
        'gpt-realtime',
    ];

    switch (oai_settings.chat_completion_source) {
        case chat_completion_sources.OPENAI:
            return audioSupportedModels.some(model => oai_settings.openai_model.includes(model));
        case chat_completion_sources.MAKERSUITE:
            return audioSupportedModels.some(model => oai_settings.google_model.includes(model));
        case chat_completion_sources.VERTEXAI:
            return audioSupportedModels.some(model => oai_settings.vertexai_model.includes(model));
        case chat_completion_sources.OPENROUTER:
            return (Array.isArray(model_list) && model_list.find(m => m.id === oai_settings.openrouter_model)?.architecture?.input_modalities?.includes('audio'));
        case chat_completion_sources.CUSTOM:
            return true;
        default:
            return false;
    }
}

/**
 * @returns {boolean}
 */
function isToolCallingSupported() {
    const model = getChatCompletionModel();

    if (main_api !== 'openai' || !oai_settings.function_calling) {
        return false;
    }

    if ([chat_completion_sources.OPENAI, chat_completion_sources.AZURE_OPENAI].includes(oai_settings.chat_completion_source)
        && (/^gpt-(?:6-astra|6\.1-(?:sol|terra))/.test(model) || (/^gpt-6-(sol|luna)/.test(model) && !['min', 'off'].includes(oai_settings.reasoning_effort)))) {
        return false;
    }

    // Post-processing will forcefully remove past tool calls from the prompt, making them useless
    const { NONE, MERGE_TOOLS, SEMI_TOOLS, STRICT_TOOLS } = custom_prompt_post_processing_types;
    const allowedPromptPostProcessing = [NONE, MERGE_TOOLS, SEMI_TOOLS, STRICT_TOOLS];
    if (!allowedPromptPostProcessing.includes(oai_settings.custom_prompt_post_processing)) {
        return false;
    }

    const currentModel = Array.isArray(model_list) ? model_list.find(m => m.id === model) : null;
    if (currentModel) {
        switch (oai_settings.chat_completion_source) {
            case chat_completion_sources.POLLINATIONS:
                return currentModel.tools;
            case chat_completion_sources.FIREWORKS:
                return currentModel.supports_tools;
            case chat_completion_sources.OPENROUTER:
                return currentModel.supported_parameters?.includes('tools');
            case chat_completion_sources.MISTRALAI:
                return currentModel.capabilities?.function_calling;
            case chat_completion_sources.AIMLAPI:
                return currentModel.features?.includes('openai/chat-completion.function');
            case chat_completion_sources.CHUTES:
                return currentModel.supported_features?.includes('tools');
            case chat_completion_sources.ELECTRONHUB:
                return currentModel.metadata?.function_call;
            case chat_completion_sources.WORKERS_AI:
                return Array.isArray(currentModel.properties) && currentModel.properties.some(p => p.property_id === 'function_calling' && p.value === 'true');
        }
    }

    const supportedSources = [
        chat_completion_sources.OPENAI,
        chat_completion_sources.CUSTOM,
        chat_completion_sources.MISTRALAI,
        chat_completion_sources.CLAUDE,
        chat_completion_sources.OPENROUTER,
        chat_completion_sources.AIMLAPI,
        chat_completion_sources.GROQ,
        chat_completion_sources.COHERE,
        chat_completion_sources.DEEPSEEK,
        chat_completion_sources.MAKERSUITE,
        chat_completion_sources.VERTEXAI,
        chat_completion_sources.AI21,
        chat_completion_sources.XAI,
        chat_completion_sources.POLLINATIONS,
        chat_completion_sources.MOONSHOT,
        chat_completion_sources.FIREWORKS,
        chat_completion_sources.COMETAPI,
        chat_completion_sources.CHUTES,
        chat_completion_sources.ELECTRONHUB,
        chat_completion_sources.AZURE_OPENAI,
        chat_completion_sources.ZAI,
        chat_completion_sources.SILICONFLOW,
        chat_completion_sources.NANOGPT,
        chat_completion_sources.WORKERS_AI,
        chat_completion_sources.MINIMAX,
    ];
    return supportedSources.includes(oai_settings.chat_completion_source);
}

function updateFeatureSupportFlags() {
    if (!newUiStarted()) return;
    newUi().settings.setSupport({
        functionCalling: isToolCallingSupported(),
        image: isImageInliningSupported(),
        video: isVideoInliningSupported(),
        audio: isAudioInliningSupported(),
    });
}

/**
 * @param {import('/ui/entry.js').NewUi['settings']} settings
 */
export function bindChatCompletionSettings(settings) {
    settings.bind(oai_settings, 'oai_settings');
    const paths = (/** @type {string[]} */ ...keys) => keys.map(key => `oai_settings.${key}`);
    settings.watch(paths('openai_max_context', 'openai_max_tokens'), () => {
        calculateOpenRouterCost();
        calculateElectronHubCost();
        calculateChutesCost();
    });
    settings.watch(paths('enable_web_search'), () => calculateOpenRouterCost());
    settings.watch(paths('media_inlining', 'function_calling', 'custom_prompt_post_processing'), () => updateFeatureSupportFlags());
    settings.watch(paths('chat_completion_source'), () => {
        model_list = [];
        updateFeatureSupportFlags();
        eventSource.emit(event_types.CHATCOMPLETION_SOURCE_CHANGED, oai_settings.chat_completion_source);
    });
    settings.watch(PAGE_PATHS[CONNECTION_MODEL.name].filter(path => path.startsWith('oai_settings.')), () => {
        calculateOpenRouterCost();
        calculateChutesCost();
        calculateElectronHubCost();
        updateFeatureSupportFlags();
        eventSource.emit(event_types.CHATCOMPLETION_MODEL_CHANGED, getChatCompletionModel());
    });
    newUi().presets.watch(() => showBiasPresets());
    updateFeatureSupportFlags();
}

export function initOpenAI() {
    // `connection/secret` is stored in both `oai_settings.secret_id` and `textgenerationwebui_settings.secret_id`.
    bindChosenSecret({
        get: () => oai_settings.secret_id ?? '',
        set: (id) => {
            oai_settings.secret_id = id;
            textgenerationwebui_settings.secret_id = id;
            saveSettingsDebounced('oai_settings.secret_id', 'textgenerationwebui_settings.secret_id');
        },
    });

    $('#openrouter_middleout').on('input', function () {
        oai_settings.openrouter_middleout = String($(this).val());
        saveSettingsDebounced('oai_settings');
    });

    if (!CSS.supports('field-sizing', 'content')) {
        $(document).on('input', '#openai_settings .autoSetHeight', function () {
            resetScrollHeight($(this));
        });
    }

    $('#openai_logit_bias_preset').on('change', onLogitBiasPresetChange);
    $('#openai_logit_bias_new_preset').on('click', createNewLogitBiasPreset);
    $('#openai_logit_bias_new_entry').on('click', createNewLogitBiasEntry);
    $('#openai_logit_bias_import_file').on('input', onLogitBiasPresetImportFileChange);
    $('#openai_logit_bias_import_preset').on('click', onLogitBiasPresetImportClick);
    $('#openai_logit_bias_export_preset').on('click', onLogitBiasPresetExportClick);
    $('#openai_logit_bias_delete_preset').on('click', onLogitBiasPresetDeleteClick);
}
