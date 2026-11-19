import { Fuse } from '../lib.js';
import { getAtPath, setAtPath } from './hash-utils.js';
import { newUi, newUiStarted } from './new-ui-page.js';

import {
    getCurrentCharacter,
    koboldai_setting_names,
    koboldai_settings,
    nai_settings,
    novelai_setting_names,
    novelai_settings,
    online_status,
    saveSettings,
    saveSettingsDebounced,
    settingsHashesStored,
} from '../script.js';
import { amount_gen, main_api, max_context } from './generation-params.js';
import { getRequestHeaders } from './request-headers.js';
import { eventSource, event_types } from './events.js';
import { groupsStore, selected_group } from './group-chats.js';
import { t } from './i18n.js';
import { applyInstructTemplate, instruct_presets, updateBindModelTemplatesState } from './instruct-mode.js';
import { kai_settings, applyKoboldPreset } from './kai-settings.js';
import { convertNovelPreset, applyNovelPreset } from './nai-settings.js';
import { applyChatCompletionPreset, oai_settings, openai_setting_names, openai_settings } from './chat-completion-settings.js';
import { POPUP_RESULT, POPUP_TYPE, Popup } from './popup.js';
import { applyContextTemplate, context_presets, getContextSettings, power_user } from './power-user.js';
import { reasoning_templates } from './reasoning.js';
import { SlashCommand } from './slash-commands/SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument } from './slash-commands/SlashCommandArgument.js';
import { enumIcons } from './slash-commands/SlashCommandCommonEnumsProvider.js';
import { SlashCommandEnumValue, enumTypes } from './slash-commands/SlashCommandEnumValue.js';
import { SlashCommandParser } from './slash-commands/SlashCommandParser.js';
import { applySystemPrompt, syncSystemPromptEnabled, checkForSystemPromptInInstructTemplate, system_prompts } from './sysprompt.js';
import { renderTemplateAsync } from './templates.js';
import {
    textgenerationwebui_settings as textgen_settings,
    textgenerationwebui_preset_names,
    textgenerationwebui_presets,
    applyTextGenPreset,
} from './textgen-settings.js';
import { CONTEXT_TEMPLATE_POWER_USER_KEYS, PRESET_EXCLUDED_KEYS, TEXT_PRESET_LENGTH_KEYS } from './preset-file-keys.js';
import { debounce, download, ensurePlainObject, equalsIgnoreCaseAndAccents, getSanitizedFilename, parseJsonFile, waitUntilCondition } from './utils.js';

const presetManagers = {};

/**
 * Automatically select a preset for current API based on character or group name.
 */
async function autoSelectPreset() {
    const presetManager = getPresetManager();

    if (!presetManager) {
        console.debug(`Preset Manager not found for API: ${main_api}`);
        return;
    }

    const name = selected_group ? groupsStore.get(selected_group)?.name : getCurrentCharacter()?.name;

    if (!name) {
        console.debug(`Preset candidate not found for API: ${main_api}`);
        return;
    }

    const preset = presetManager.findPreset(name);
    const selectedPreset = presetManager.getSelectedPreset();

    if (preset === selectedPreset) {
        console.debug(`Preset already selected for API: ${main_api}, name: ${name}`);
        return;
    }

    if (preset !== undefined && preset !== null) {
        console.log(`Preset found for API: ${main_api}, name: ${name}`);
        await presetManager.selectPreset(preset);
    }
}

/**
 * Gets a preset manager by API id.
 * @param {string} apiId API id
 * @returns {PresetManager} Preset manager
 */
export function getPresetManager(apiId = '') {
    if (apiId === 'koboldhorde') {
        apiId = 'kobold';
    }
    if (!apiId) {
        apiId = main_api == 'koboldhorde' ? 'kobold' : main_api;
    }

    if (!Object.keys(presetManagers).includes(apiId)) {
        return null;
    }

    return presetManagers[apiId];
}

/**
 * Registers preset managers for all select elements with data-preset-manager-for attribute.
 */
function registerPresetManagers() {
    for (const family of Object.keys(solidPresetContainers)) presetManagers[family] = new PresetManager(null, family);
    $('select[data-preset-manager-for]').each((_, e) => {
        const forData = $(e).data('preset-manager-for');
        for (const apiId of forData.split(',')) {
            console.debug(`Registering preset manager for API: ${apiId}`);
            presetManagers[apiId] = new PresetManager($(e), apiId);
        }
    });
}

class PresetManager {
    constructor(select, apiId) {
        this.select = select;
        this.apiId = apiId;
        if (!this.hasSolidControls()) this._observeSelectChanges();
    }

    hasSolidControls() {
        return Object.hasOwn(solidPresetContainers, this.apiId);
    }

    _observeSelectChanges() {
        this._applyingOrder = false;
        const applyDebounced = debounce(() => {
            if (!this._applyingOrder) {
                this.applyOrder();
            }
        }, 100);
        // eslint-disable-next-line no-restricted-syntax -- watches the page from before the ban: whatever changes it is to say so
        const observer = new MutationObserver(() => applyDebounced());
        observer.observe($(this.select).get(0), { childList: true });
    }

    static masterSections = {
        'instruct': {
            name: 'Instruct Template',
            getData: () => {
                const manager = getPresetManager('instruct');
                const name = manager.getSelectedPresetName();
                return manager.getPresetSettings(name);
            },
            setData: (data) => {
                const manager = getPresetManager('instruct');
                const name = data.name;
                return manager.savePreset(name, data);
            },
            isValid: (data) => PresetManager.isPossiblyInstructData(data),
        },
        'context': {
            name: 'Context Template',
            getData: () => {
                const manager = getPresetManager('context');
                const name = manager.getSelectedPresetName();
                return manager.getPresetSettings(name);
            },
            setData: (data) => {
                const manager = getPresetManager('context');
                const name = data.name;
                return manager.savePreset(name, data);
            },
            isValid: (data) => PresetManager.isPossiblyContextData(data),
        },
        'sysprompt': {
            name: 'System Prompt',
            getData: () => {
                const manager = getPresetManager('sysprompt');
                const name = manager.getSelectedPresetName();
                return manager.getPresetSettings(name);
            },
            setData: (data) => {
                const manager = getPresetManager('sysprompt');
                const name = data.name;
                return manager.savePreset(name, data);
            },
            isValid: (data) => PresetManager.isPossiblySystemPromptData(data),
        },
        'preset': {
            name: 'Text Completion Preset',
            getData: () => {
                const manager = getPresetManager('textgenerationwebui');
                const name = manager.getSelectedPresetName();
                const data = manager.getPresetSettings(name);
                data.name = name;
                return data;
            },
            setData: (data) => {
                const manager = getPresetManager('textgenerationwebui');
                const name = data.name;
                return manager.savePreset(name, data);
            },
            isValid: (data) => PresetManager.isPossiblyTextCompletionData(data),
        },
        'reasoning': {
            name: 'Reasoning Formatting',
            getData: () => {
                const manager = getPresetManager('reasoning');
                const name = manager.getSelectedPresetName();
                return manager.getPresetSettings(name);
            },
            setData: (data) => {
                const manager = getPresetManager('reasoning');
                const name = data.name;
                return manager.savePreset(name, data);
            },
            isValid: (data) => PresetManager.isPossiblyReasoningData(data),
        },
        'srw': {
            name: 'Start Reply With',
            getData: () => {
                return {
                    value: power_user.user_prompt_bias ?? '',
                };
            },
            setData: (data) => {
                power_user.user_prompt_bias = data.value ?? '';
                $('#start_reply_with').val(power_user.user_prompt_bias);
                return saveSettingsDebounced('power_user.user_prompt_bias');
            },
            isValid: (data) => PresetManager.isPossiblyStartReplyWithData(data),
        },
    };

    static isPossiblyInstructData(data) {
        const instructProps = ['name', 'input_sequence', 'output_sequence'];
        return data && instructProps.every(prop => Object.keys(data).includes(prop));
    }

    static isPossiblyContextData(data) {
        const contextProps = ['name', 'story_string'];
        return data && contextProps.every(prop => Object.keys(data).includes(prop));
    }

    static isPossiblySystemPromptData(data) {
        const sysPromptProps = ['name', 'content'];
        return data && sysPromptProps.every(prop => Object.keys(data).includes(prop));
    }

    static isPossiblyTextCompletionData(data) {
        const textCompletionProps = ['temp', 'top_k', 'top_p', 'rep_pen'];
        return data && textCompletionProps.every(prop => Object.keys(data).includes(prop));
    }

    static isPossiblyReasoningData(data) {
        const reasoningProps = ['name', 'prefix', 'suffix', 'separator'];
        return data && reasoningProps.every(prop => Object.keys(data).includes(prop));
    }

    static isPossiblyStartReplyWithData(data) {
        return data && 'value' in data && 'show' in data;
    }

    /**
     * Imports master settings from JSON data.
     * @param {object} data Data to import
     * @param {string} fileName File name
     * @returns {Promise<void>}
     */
    static async performMasterImport(data, fileName) {
        if (!data || typeof data !== 'object') {
            toastr.error(t`Invalid data provided for master import`);
            return;
        }

        // Check for legacy file imports
        // 1. Instruct Template
        if (this.isPossiblyInstructData(data)) {
            toastr.info(t`Importing instruct template...`, t`Instruct template detected`);
            return await getPresetManager('instruct').savePreset(data.name, data);
        }

        // 2. Context Template
        if (this.isPossiblyContextData(data)) {
            toastr.info(t`Importing as context template...`, t`Context template detected`);
            return await getPresetManager('context').savePreset(data.name, data);
        }

        // 3. System Prompt
        if (this.isPossiblySystemPromptData(data)) {
            toastr.info(t`Importing as system prompt...`, t`System prompt detected`);
            return await getPresetManager('sysprompt').savePreset(data.name, data);
        }

        // 4. Text Completion settings
        if (this.isPossiblyTextCompletionData(data)) {
            toastr.info(t`Importing as settings preset...`, t`Text Completion settings detected`);
            return await getPresetManager('textgenerationwebui').savePreset(fileName, data);
        }

        // 5. Reasoning Template
        if (this.isPossiblyReasoningData(data)) {
            toastr.info(t`Importing as reasoning template...`, t`Reasoning template detected`);
            return await getPresetManager('reasoning').savePreset(data.name, data);
        }

        const validSections = [];
        for (const [key, section] of Object.entries(this.masterSections)) {
            if (key in data && section.isValid(data[key])) {
                validSections.push(key);
            }
        }

        if (validSections.length === 0) {
            toastr.error(t`No valid sections found in imported data`);
            return;
        }

        const sectionNames = validSections.reduce((acc, key) => {
            acc[key] = { key: key, name: this.masterSections[key].name, preset: data[key]?.name || '' };
            return acc;
        }, {});

        const html = $(await renderTemplateAsync('masterImport', { sections: sectionNames }));
        const popup = new Popup(html, POPUP_TYPE.CONFIRM, '', {
            okButton: t`Import`,
            cancelButton: t`Cancel`,
        });

        const result = await popup.show();

        // Import cancelled
        if (result !== POPUP_RESULT.AFFIRMATIVE) {
            return;
        }

        const importedSections = [];
        const confirmedSections = html.find('input:checked').map((_, el) => el instanceof HTMLInputElement && el.value).get();

        if (confirmedSections.length === 0) {
            toastr.info(t`No sections selected for import`);
            return;
        }

        for (const section of confirmedSections) {
            const sectionData = data[section];
            const masterSection = this.masterSections[section];
            if (sectionData && masterSection) {
                await masterSection.setData(sectionData);
                importedSections.push(masterSection.name);
            }
        }

        toastr.success(t`Imported ${importedSections.length} settings: ${importedSections.join(', ')}`);
    }

    /**
     * Exports master settings to JSON data.
     * @returns {Promise<string>} JSON data
     */
    static async performMasterExport() {
        const sectionNames = Object.entries(this.masterSections).reduce((acc, [key, section]) => {
            acc[key] = { key: key, name: section.name, checked: !['preset', 'srw'].includes(key) };
            return acc;
        }, {});
        const html = $(await renderTemplateAsync('masterExport', { sections: sectionNames }));

        const popup = new Popup(html, POPUP_TYPE.CONFIRM, '', {
            okButton: t`Export`,
            cancelButton: t`Cancel`,
        });

        const result = await popup.show();

        // Export cancelled
        if (result !== POPUP_RESULT.AFFIRMATIVE) {
            return;
        }

        const confirmedSections = html.find('input:checked').map((_, el) => el instanceof HTMLInputElement && el.value).get();
        const data = {};

        if (confirmedSections.length === 0) {
            toastr.info(t`No sections selected for export`);
            return;
        }

        for (const section of confirmedSections) {
            const masterSection = this.masterSections[section];
            if (masterSection) {
                data[section] = masterSection.getData();
            }
        }

        return JSON.stringify(data, null, 4);
    }

    /**
     * Gets all preset names.
     * @returns {string[]} List of preset names
     */
    getAllPresets() {
        if (this.hasSolidControls()) {
            const { preset_names } = this.getPresetList();
            const names = Array.isArray(preset_names) ? [...preset_names]
                : Object.keys(preset_names).sort((a, b) => preset_names[a] - preset_names[b]);
            return this.apiId === 'kobold' ? ['GUI KoboldAI Settings', ...names] : names;
        }
        return $(this.select).find('option').map((_, el) => el.text).toArray();
    }

    /**
     * Finds a preset by name.
     * @param {string} name Preset name
     * @returns {any} Preset value
     */
    findPreset(name) {
        if (this.hasSolidControls()) {
            if (this.apiId === 'kobold' && (name === 'gui' || name === 'GUI KoboldAI Settings')) return 'gui';
            const { preset_names } = this.getPresetList();
            if (this.isKeyedApi()) return preset_names.includes(name) ? name : undefined;
            return Object.hasOwn(preset_names, name) ? String(preset_names[name]) : undefined;
        }
        return $(this.select).find('option').filter(function () {
            return $(this).text() === name;
        }).val();
    }

    /**
     * Gets the selected preset value.
     * @returns {any} Selected preset value
     */
    getSelectedPreset() {
        if (this.hasSolidControls()) return this.findPreset(this.getSelectedPresetName());
        return $(this.select).find('option:selected').val();
    }

    /**
     * Gets the selected preset name.
     * @returns {string} Selected preset name
     */
    getSelectedPresetName() {
        if (this.hasSolidControls()) {
            const { settings } = this.getPresetList();
            const name = settings[solidPresetContainers[this.apiId].selection] ?? '';
            return this.apiId === 'kobold' && name === 'gui' ? 'GUI KoboldAI Settings' : name;
        }
        return $(this.select).find('option:selected').text();
    }

    /**
     * Selects a preset by option value.
     * Generation preset application is awaited before follow-up actions run.
     * @param {string} value Preset option value
     * @returns {Promise<void>}
     */
    async selectPreset(value) {
        if (this.hasSolidControls()) {
            const { preset_names } = this.getPresetList();
            const name = this.apiId === 'kobold' && value === 'gui' ? 'gui'
                : this.isKeyedApi() ? String(value)
                    : Object.keys(preset_names).find(name => String(preset_names[name]) === String(value));
            if (name === undefined) throw new Error(`Unknown preset value: ${value}`);
            if (newUiStarted()) await newUi().presets.select(this.apiId, name);
            else await solidPresetContainers[this.apiId].apply(name);
            return;
        }
        const option = $(this.select).filter(function () {
            return $(this).val() === value;
        });
        option.prop('selected', true);
        $(this.select).val(value).trigger('change');
    }

    /**
     * Updates the preset select element with the current API presets.
     * @param {object} [options] Options for saving the preset
     * @param {boolean} [options.skipUpdate=false] If true, skips updating the preset list after saving.
     */
    async updatePreset(option = { skipUpdate: false }) {
        if (this.getSelectedPreset() === 'gui') {
            toastr.info(t`Cannot update GUI preset`);
            return;
        }

        const name = this.getSelectedPresetName();
        await this.savePreset(name, null, option);

        const successToast = !this.isAdvancedFormatting() ? t`Preset updated` : t`Template updated`;
        toastr.success(successToast);
    }

    /**
     * Saves the currently selected preset with a new name.
     */
    async savePresetAs() {
        const inputValue = this.getSelectedPresetName();
        const popupText = !this.isAdvancedFormatting() ? '<h4>' + t`Hint: Use a character/group name to bind preset to a specific chat.` + '</h4>' : '';
        const headerText = !this.isAdvancedFormatting() ? t`Preset name:` : t`Template name:`;
        const name = await Popup.show.input(headerText, popupText, inputValue);
        if (!name) {
            console.log('Preset name not provided');
            return;
        }

        await this.savePreset(name);

        const successToast = !this.isAdvancedFormatting() ? t`Preset saved` : t`Template saved`;
        toastr.success(successToast);
    }

    /**
     * Saves a preset with the given name and settings.
     * @param {string} name Name of the preset to save
     * @param {object} [settings] Settings to save as the preset. If not provided, uses the current preset settings.
     * @param {object} [options] Options for saving the preset
     * @param {boolean} [options.skipUpdate=false] If true, skips updating the preset list after saving.
     */
    async savePreset(name, settings, { skipUpdate = false } = {}) {
        if (this.apiId === 'instruct' && settings) {
            await checkForSystemPromptInInstructTemplate(name, settings);
        }
        if (this.hasSolidControls()) {
            if (this.apiId === 'novel' && settings) settings = convertNovelPreset(settings);
            await newUi().presets.save(this.apiId, name, settings ?? undefined, !skipUpdate);
            return;
        }

        if (this.apiId === 'novel' && settings) {
            settings = convertNovelPreset(settings);
        }

        const preset = settings ?? this.getPresetSettings(name);

        const response = await fetch('/api/presets/save', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ preset, name, apiId: this.apiId }),
        });

        if (!response.ok) {
            toastr.error(t`Check the server connection and reload the page to prevent data loss.`, t`Preset could not be saved`);
            console.error('Preset could not be saved', response);
            throw new Error('Preset could not be saved');
        }

        const data = await response.json();
        name = data.name;

        if (skipUpdate) {
            console.debug(`Preset ${name} saved, but not updating the list`);
            return;
        }

        this.updateList(name, preset);
    }

    /**
     * Renames the currently selected preset.
     * @param {string} newName New name for the preset
     */
    async renamePreset(newName) {
        const oldName = this.getSelectedPresetName();
        if (this.hasSolidControls()) {
            await newUi().presets.rename(this.apiId, oldName, newName);
            return;
        }
        if (equalsIgnoreCaseAndAccents(oldName, newName)) {
            throw new Error('New name must be different from old name');
        }

        const response = await fetch('/api/presets/rename', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ name: oldName, newName, apiId: this.apiId }),
        });

        if (!response.ok) {
            toastr.error(t`Check the server connection and reload the page to prevent data loss.`, t`Preset could not be renamed`);
            console.error('Preset could not be renamed', response);
            throw new Error('Preset could not be renamed');
        }

        const data = await response.json();
        const { preset_names, presets } = this.getPresetList();
        const oldIndex = this.isKeyedApi() ? preset_names.indexOf(oldName) : preset_names[oldName];
        const preset = presets[oldIndex];

        if (this.isKeyedApi()) {
            $(this.select).find(`option[value="${oldName}"]`).remove();
            preset_names.splice(oldIndex, 1);
            presets.splice(oldIndex, 1);
        } else {
            $(this.select).find(`option[value="${oldIndex}"]`).remove();
            delete preset_names[oldName];
        }

        if (preset && typeof preset === 'object' && 'name' in preset) {
            preset.name = data.name;
        }

        this.updateList(data.name, preset);
    }

    /**
     * Gets a list of presets for the API.
     * @param {string} [api] API ID. If not specified, uses the current API ID.
     * @returns {{presets: any[], preset_names: object, settings: object}}
     */
    getPresetList(api) {
        let presets = [];
        let preset_names = {};
        let settings = {};

        // If no API specified, use the current API
        if (api === undefined) {
            api = this.apiId;
        }

        switch (api) {
            case 'koboldhorde':
            case 'kobold':
                presets = koboldai_settings;
                preset_names = koboldai_setting_names;
                settings = kai_settings;
                break;
            case 'novel':
                presets = novelai_settings;
                preset_names = novelai_setting_names;
                settings = nai_settings;
                break;
            case 'textgenerationwebui':
                presets = textgenerationwebui_presets;
                preset_names = textgenerationwebui_preset_names;
                settings = textgen_settings;
                break;
            case 'openai':
                presets = openai_settings;
                preset_names = openai_setting_names;
                settings = oai_settings;
                break;
            case 'context':
                presets = context_presets;
                preset_names = context_presets.map(x => x.name);
                settings = power_user.context;
                break;
            case 'instruct':
                presets = instruct_presets;
                preset_names = instruct_presets.map(x => x.name);
                settings = power_user.instruct;
                break;
            case 'sysprompt':
                presets = system_prompts;
                preset_names = system_prompts.map(x => x.name);
                settings = power_user.sysprompt;
                break;
            case 'reasoning':
                presets = reasoning_templates;
                preset_names = reasoning_templates.map(x => x.name);
                settings = power_user.reasoning;
                break;
            default:
                console.warn(`Unknown API ID ${api}`);
        }

        return { presets, preset_names, settings };
    }

    /**
     * Returns true if the API is keyed, meaning it uses a name to identify presets.
     */
    isKeyedApi() {
        return this.apiId == 'textgenerationwebui' || this.isAdvancedFormatting();
    }

    /**
     * Returns true if the API is from Advanced Formatting group.
     */
    isAdvancedFormatting() {
        return ['context', 'instruct', 'sysprompt', 'reasoning'].includes(this.apiId);
    }

    /**
     * Updates the preset list with a new or existing preset.
     * @param {string} name Name of the preset
     * @param {object} preset Preset object
     */
    updateList(name, preset) {
        if (this.hasSolidControls()) return newUi().presets.save(this.apiId, name, preset);
        const { presets, preset_names } = this.getPresetList();
        const presetExists = this.isKeyedApi() ? preset_names.includes(name) : Object.keys(preset_names).includes(name);

        if (presetExists) {
            if (this.isKeyedApi()) {
                presets[preset_names.indexOf(name)] = preset;
                $(this.select).find(`option[value="${name}"]`).prop('selected', true);
                $(this.select).val(name).trigger('change');
            } else {
                const value = preset_names[name];
                presets[value] = preset;
                $(this.select).find(`option[value="${value}"]`).prop('selected', true);
                $(this.select).val(value).trigger('change');
            }
        } else {
            presets.push(preset);
            const value = presets.length - 1;

            if (this.isKeyedApi()) {
                preset_names[value] = name;
                const option = $('<option></option>', { value: name, text: name, selected: true });
                $(this.select).append(option);
                $(this.select).val(name).trigger('change');
            } else {
                preset_names[name] = value;
                const option = $('<option></option>', { value: value, text: name, selected: true });
                $(this.select).append(option);
                $(this.select).val(value).trigger('change');
            }
        }
    }

    /**
     * Gets the preset settings for the given name.
     * @param {string} name Name of the preset
     * @returns {object} Preset settings object for the given name
     */
    getPresetSettings(name) {
        function getSettingsByApiId(apiId) {
            switch (apiId) {
                case 'koboldhorde':
                case 'kobold':
                    return kai_settings;
                case 'novel':
                    return nai_settings;
                case 'textgenerationwebui':
                    return textgen_settings;
                case 'context': {
                    const context_preset = getContextSettings();
                    context_preset.name = name || power_user.context.preset;
                    return context_preset;
                }
                case 'instruct': {
                    const instruct_preset = structuredClone(power_user.instruct);
                    instruct_preset.name = name || power_user.instruct.preset;
                    return instruct_preset;
                }
                case 'sysprompt': {
                    const sysprompt_preset = structuredClone(power_user.sysprompt);
                    sysprompt_preset.name = name || power_user.sysprompt.name;
                    return sysprompt_preset;
                }
                case 'reasoning': {
                    const reasoning_preset = structuredClone(power_user.reasoning);
                    reasoning_preset.name = name || power_user.reasoning.preset;
                    return reasoning_preset;
                }
                default:
                    console.warn(`Unknown API ID ${apiId}`);
                    return {};
            }
        }

        /** @type {Record<string, any>} */
        const settings = Object.assign({}, getSettingsByApiId(this.apiId));

        for (const key of PRESET_EXCLUDED_KEYS) {
            if (Object.hasOwn(settings, key)) {
                delete settings[key];
            }
        }

        if (!this.isAdvancedFormatting() && this.apiId !== 'openai') {
            const lengths = { amount_gen, max_context };
            for (const [key, setting] of Object.entries(TEXT_PRESET_LENGTH_KEYS)) settings[key] = lengths[setting];
        }

        return settings;
    }

    /**
     * Retrieves a completion preset by name.
     * @param {string} name Name of the preset to retrieve
     * @returns {any} Preset object if found, otherwise undefined
     */
    getCompletionPresetByName(name) {
        // Retrieve a completion preset by name. Return undefined if not found.
        let { presets, preset_names } = this.getPresetList();
        let preset;

        // Some APIs use an array of names, others use an object of {name: index}
        if (Array.isArray(preset_names)) {  // array of names
            if (preset_names.includes(name)) {
                preset = presets[preset_names.indexOf(name)];
            }
        } else {  // object of {names: index}
            if (preset_names[name] !== undefined) {
                preset = presets[preset_names[name]];
            }
        }

        if (preset === undefined) {
            console.error(`Preset ${name} not found`);
        }

        // if the preset isn't found, returns undefined
        return preset;
    }

    /**
     * Deletes a preset by name. If not provided, deletes the currently selected preset.
     * @param {string} [name] Name of the preset to delete.
     */
    async deletePreset(name) {
        if (this.hasSolidControls()) {
            await newUi().presets.remove(this.apiId, name || this.getSelectedPresetName());
            return true;
        }
        const { preset_names, presets } = this.getPresetList();
        const value = name ? (this.isKeyedApi() ? this.findPreset(name) : name) : this.getSelectedPreset();
        const nameToDelete = name || this.getSelectedPresetName();

        if (value == 'gui') {
            toastr.info(t`Cannot delete GUI preset`);
            return;
        }

        if (this.isKeyedApi()) {
            $(this.select).find(`option[value="${value}"]`).remove();
            const index = preset_names.indexOf(nameToDelete);
            preset_names.splice(index, 1);
            presets.splice(index, 1);
        } else {
            const index = preset_names[nameToDelete];
            $(this.select).find(`option[value="${index}"]`).remove();
            delete preset_names[nameToDelete];
        }

        // switch in UI only when deleting currently selected preset
        const switchPresets = !name || this.getSelectedPresetName() == name;

        if (Object.keys(preset_names).length && switchPresets) {
            const nextPresetName = Object.keys(preset_names)[0];
            const newValue = preset_names[nextPresetName];
            $(this.select).find(`option[value="${newValue}"]`).attr('selected', 'true');
            $(this.select).trigger('change');
        }

        const response = await fetch('/api/presets/delete', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ name: nameToDelete, apiId: this.apiId }),
        });

        return response.ok;
    }

    /**
     * Retrieves the default preset for the API from the server.
     * @param {string} name Name of the preset to restore
     * @returns {Promise<any>} Default preset object, or undefined if the request fails
     */
    async getDefaultPreset(name) {
        const response = await fetch('/api/presets/restore', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ name, apiId: this.apiId }),
        });

        if (!response.ok) {
            const errorToast = !this.isAdvancedFormatting() ? t`Failed to restore default preset` : t`Failed to restore default template`;
            toastr.error(errorToast);
            return;
        }

        return await response.json();
    }

    /**
     * Reads a preset extension field from the preset.
     * @param {object} options
     * @param {string} [options.name] Name of the preset. If not provided, uses the currently selected preset name.
     * @param {string} options.path Path to the preset extension field, e.g. 'myextension.data'. If empty, reads the entire extensions object.
     * @return {any} The value of the preset extension field, or null if not found.
     */
    readPresetExtensionField({ name, path }) {
        const { settings } = this.getPresetList();
        const selectedName = this.getSelectedPresetName();
        const presetName = name || selectedName;

        // Read from settings if the selected preset is the same as the provided name
        if (settings && selectedName === presetName) {
            const settingsExtensions = ensurePlainObject(settings.extensions || {});
            return path ? getAtPath(settingsExtensions, path) ?? null : settingsExtensions;
        }

        // Otherwise, read from the preset by name
        const preset = this.getCompletionPresetByName(presetName);
        if (!preset) {
            return null;
        }

        const presetExtensions = ensurePlainObject(preset.extensions || {});
        const value = path ? getAtPath(presetExtensions, path) ?? null : presetExtensions;
        return value;
    }

    applyOrder() {
        const order = power_user.preset_order?.[this.apiId];
        if (!Array.isArray(order) || order.length === 0) {
            return;
        }
        if (this.hasSolidControls()) return newUi().presets.order(this.apiId, order);

        const selectEl = $(this.select).get(0);
        const options = Array.from(selectEl.options);
        if (options.length === 0) {
            return;
        }

        const selectedValue = selectEl.value;

        /** @type {Map<string, HTMLOptionElement[]>} */
        const byName = new Map();
        for (const opt of options) {
            const list = byName.get(opt.text) ?? [];
            list.push(opt);
            byName.set(opt.text, list);
        }

        const sorted = [];
        for (const name of order) {
            const list = byName.get(name);
            if (list) {
                sorted.push(...list);
                byName.delete(name);
            }
        }
        for (const list of byName.values()) {
            sorted.push(...list);
        }

        this._applyingOrder = true;
        try {
            for (const opt of sorted) {
                selectEl.appendChild(opt);
            }
            selectEl.value = selectedValue;
        } finally {
            this._applyingOrder = false;
        }
    }

    async reorderPresets() {
        if (this.hasSolidControls()) {
            newUi().presets.editOrder(this.apiId);
            return;
        }
        const items = this.getAllPresets().filter(name => !(this.apiId === 'kobold' && name === 'GUI KoboldAI Settings'));
        if (items.length === 0) {
            toastr.info(t`No presets to reorder`);
            return;
        }

        const listItems = items.map(name => {
            const li = $('<li class="preset-reorder-item"><i class="fa-solid fa-grip-vertical preset-reorder-grip"></i><span></span></li>');
            li.attr('data-preset-name', name);
            li.find('span').text(name);
            return li;
        });

        const html = $('<div class="preset-reorder-container"><ul class="preset-reorder-list"></ul></div>');
        const list = html.find('.preset-reorder-list');
        for (const li of listItems) {
            list.append(li);
        }

        html.find('.preset-reorder-list').sortable({
            delay: 30,
            animation: 150,
            handle: '.preset-reorder-item',
        });

        const popup = new Popup(html, POPUP_TYPE.CONFIRM, '', {
            okButton: t`Apply`,
            cancelButton: t`Cancel`,
            wide: false,
            large: false,
        });

        const result = await popup.show();

        if (result !== POPUP_RESULT.AFFIRMATIVE) {
            return;
        }

        const newOrder = html.find('.preset-reorder-item').map((_, el) => $(el).data('preset-name')).toArray();
        if (!power_user.preset_order) {
            power_user.preset_order = {};
        }
        power_user.preset_order[this.apiId] = newOrder;
        this.applyOrder();
        saveSettingsDebounced('power_user.preset_order');
        toastr.success(t`Preset order saved`);
    }

    /**
     * @returns {string|undefined}
     */
    getExtensionsSettingsKey() {
        switch (this.apiId) {
            case 'koboldhorde':
            case 'kobold':
                return 'kai_settings.extensions';
            case 'novel':
                return 'nai_settings.extensions';
            case 'textgenerationwebui':
                return 'textgenerationwebui_settings.extensions';
            case 'openai':
                return 'oai_settings.extensions';
            case 'context':
                return 'power_user.context.extensions';
            case 'instruct':
                return 'power_user.instruct.extensions';
            case 'sysprompt':
                return 'power_user.sysprompt.extensions';
            case 'reasoning':
                return 'power_user.reasoning.extensions';
            default:
                return undefined;
        }
    }

    /**
     * Writes a value to a preset extension field.
     * @param {object} options
     * @param {string} [options.name] Name of the preset. If not provided, uses the currently selected preset name.
     * @param {string} options.path Path to the preset extension field, e.g. 'myextension.data'. If empty, writes to the root of the extensions object.
     * @param {any} options.value Value to write to the preset extension field.
     * @return {Promise<void>} Resolves when the preset is saved.
     */
    async writePresetExtensionField({ name, path, value }) {
        const { settings } = this.getPresetList();
        const selectedName = this.getSelectedPresetName();
        const presetName = name || selectedName;

        // Write to settings if the selected preset is the same as the provided name
        if (settings && selectedName === presetName) {
            // Set the value at the specified path
            settings.extensions = ensurePlainObject(settings.extensions || {});
            path ? setAtPath(settings.extensions, path, value) : (settings.extensions = value);
            const settingsKey = this.getExtensionsSettingsKey();
            settingsKey ? await saveSettings(settingsKey) : await saveSettings();
        }

        // Also update the preset by name
        const preset = this.getCompletionPresetByName(presetName);
        if (!preset) {
            return;
        }

        // Set the value at the specified path
        preset.extensions = ensurePlainObject(preset.extensions || {});
        path ? setAtPath(preset.extensions, path, value) : (preset.extensions = value);

        const response = await fetch('/api/presets/save-partial', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ name: presetName, apiId: this.apiId, path, value }),
        });

        if (!response.ok) {
            toastr.error(t`Check the server connection and reload the page to prevent data loss.`, t`Preset could not be saved`);
            console.error('Preset extension field could not be saved', response);
        }
    }
}

/**
 * Selects a preset by name for current API.
 * @param {any} _ Named arguments
 * @param {string} name Unnamed arguments
 * @returns {Promise<string>} Selected or current preset name
 */
async function presetCommandCallback(_, name) {
    const shouldReconnect = online_status !== 'no_connection';
    const presetManager = getPresetManager();
    const allPresets = presetManager.getAllPresets();
    const currentPreset = presetManager.getSelectedPresetName();

    if (!presetManager) {
        console.debug(`Preset Manager not found for API: ${main_api}`);
        return '';
    }

    if (!name) {
        console.log('No name provided for /preset command, using current preset');
        return currentPreset;
    }

    if (!Array.isArray(allPresets) || allPresets.length === 0) {
        console.log(`No presets found for API: ${main_api}`);
        return currentPreset;
    }

    // Find exact match
    const exactMatch = allPresets.find(p => p.toLowerCase().trim() === name.toLowerCase().trim());

    if (exactMatch) {
        console.log('Found exact preset match', exactMatch);

        if (currentPreset !== exactMatch) {
            const presetValue = presetManager.findPreset(exactMatch);

            if (presetValue) {
                await presetManager.selectPreset(presetValue);
                shouldReconnect && await waitForConnection();
            }
        }

        return exactMatch;
    } else {
        // Find fuzzy match
        const fuse = new Fuse(allPresets);
        const fuzzyMatch = fuse.search(name);

        if (!fuzzyMatch.length) {
            console.warn(`WARN: Preset found with name ${name}`);
            return currentPreset;
        }

        const fuzzyPresetName = fuzzyMatch[0].item;
        const fuzzyPresetValue = presetManager.findPreset(fuzzyPresetName);

        if (fuzzyPresetValue) {
            console.log('Found fuzzy preset match', fuzzyPresetName);

            if (currentPreset !== fuzzyPresetName) {
                await presetManager.selectPreset(fuzzyPresetValue);
                shouldReconnect && await waitForConnection();
            }
        }

        return fuzzyPresetName;
    }
}

/**
 * Waits for API connection to be established.
 */
async function waitForConnection() {
    try {
        await waitUntilCondition(() => online_status !== 'no_connection', 10000, 100);
    } catch {
        console.log('Timeout waiting for API to connect');
    }
}

export async function initPresetManager() {
    eventSource.on(event_types.CHAT_CHANGED, autoSelectPreset);
    registerPresetManagers();
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'preset',
        callback: presetCommandCallback,
        returns: 'current preset',
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'name',
                typeList: [ARGUMENT_TYPE.STRING],
                enumProvider: () => getPresetManager().getAllPresets().map(preset => new SlashCommandEnumValue(preset, null, enumTypes.enum, enumIcons.preset)),
            }),
        ],
        helpString: `
            <div>
                Sets a preset by name for the current API. Gets the current preset if no name is provided.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code>/preset myPreset</code></pre>
                    </li>
                    <li>
                        <pre><code>/preset</code></pre>
                    </li>
                </ul>
            </div>
        `,
    }));


    $('select[data-preset-manager-for]').each((_, e) => {
        const apiIds = $(e).data('preset-manager-for').split(',');
        const apiId = apiIds[0];
        const anchorBtn = $(`[data-preset-manager-restore="${apiId}"]`).add(`[data-preset-manager-rename="${apiId}"]`).last();
        if (anchorBtn.length) {
            const isIconStyle = anchorBtn.is('i');
            const reorderBtn = isIconStyle
                ? $(`<i data-preset-manager-reorder="${apiId}" class="menu_button fa-solid fa-arrow-down-1-9" title="Reorder presets" data-i18n="[title]Reorder presets"></i>`)
                : $(`<div data-preset-manager-reorder="${apiId}" class="menu_button menu_button_icon" title="Reorder presets" data-i18n="[title]Reorder presets"><i class="fa-fw fa-solid fa-arrow-down-1-9"></i></div>`);
            anchorBtn.after(reorderBtn);
        }
    });

    $(document).on('click', '[data-preset-manager-reorder]', async function () {
        const apiId = $(this).data('preset-manager-reorder');
        const presetManager = getPresetManager(apiId);

        if (!presetManager) {
            console.warn(`Preset Manager not found for API: ${apiId}`);
            return;
        }

        await presetManager.reorderPresets();
    });

    $(document).on('click', '[data-preset-manager-update]', async function () {
        const apiId = $(this).data('preset-manager-update');
        const presetManager = getPresetManager(apiId);

        if (!presetManager) {
            console.warn(`Preset Manager not found for API: ${apiId}`);
            return;
        }

        await presetManager.updatePreset();
    });

    $(document).on('click', '[data-preset-manager-new]', async function () {
        const apiId = $(this).data('preset-manager-new');
        const presetManager = getPresetManager(apiId);

        if (!presetManager) {
            console.warn(`Preset Manager not found for API: ${apiId}`);
            return;
        }

        await presetManager.savePresetAs();
    });

    $(document).on('click', '[data-preset-manager-rename]', async function () {
        const apiId = $(this).data('preset-manager-rename');
        const presetManager = getPresetManager(apiId);

        if (!presetManager) {
            console.warn(`Preset Manager not found for API: ${apiId}`);
            return;
        }

        const popupHeader = !presetManager.isAdvancedFormatting() ? t`Rename preset` : t`Rename template`;
        const oldName = presetManager.getSelectedPresetName();
        const newName = await getSanitizedFilename(await Popup.show.input(popupHeader, t`Enter a new name:`, oldName) || '');
        if (!newName || oldName === newName) {
            console.debug(!presetManager.isAdvancedFormatting() ? 'Preset rename cancelled' : 'Template rename cancelled');
            return;
        }
        if (equalsIgnoreCaseAndAccents(oldName, newName)) {
            toastr.warning(t`Name not accepted, as it is the same as before (ignoring case and accents).`, t`Rename Preset`);
            return;
        }

        const extensions = presetManager.readPresetExtensionField({ name: oldName, path: '' });
        await presetManager.renamePreset(newName);
        await presetManager.writePresetExtensionField({ name: newName, path: '', value: extensions });
    });

    $(document).on('click', '[data-preset-manager-export]', async function () {
        const apiId = $(this).data('preset-manager-export');
        const presetManager = getPresetManager(apiId);

        if (!presetManager) {
            console.warn(`Preset Manager not found for API: ${apiId}`);
            return;
        }

        const name = presetManager.getSelectedPresetName();
        const preset = presetManager.getPresetSettings(name);
        const data = JSON.stringify(preset, null, 4);
        download(data, `${name}.json`, 'application/json');
    });

    $(document).on('click', '[data-preset-manager-import]', async function () {
        const apiId = $(this).data('preset-manager-import');
        $(`[data-preset-manager-file="${apiId}"]`).trigger('click');
    });

    $(document).on('change', '[data-preset-manager-file]', async function (e) {
        const apiId = $(this).data('preset-manager-file');
        const presetManager = getPresetManager(apiId);

        if (!presetManager) {
            console.warn(`Preset Manager not found for API: ${apiId}`);
            return;
        }

        const file = e.target.files[0];

        if (!file) {
            return;
        }

        const fileName = file.name.replace('.json', '').replace('.settings', '');
        const data = await parseJsonFile(file);
        const name = data?.name ?? fileName;
        data.name = name;

        await presetManager.savePreset(name, data);
        e.target.value = null;
    });

    $(document).on('click', '[data-preset-manager-delete]', async function () {
        const apiId = $(this).data('preset-manager-delete');
        const presetManager = getPresetManager(apiId);

        if (!presetManager) {
            console.warn(`Preset Manager not found for API: ${apiId}`);
            return;
        }

        const headerText = !presetManager.isAdvancedFormatting() ? t`Delete this preset?` : t`Delete this template?`;
        const confirm = await Popup.show.confirm(headerText, t`This action is irreversible and your current settings will be overwritten.`);
        if (!confirm) {
            return;
        }

        const result = await presetManager.deletePreset();

        if (!result) {
            const warningToast = !presetManager.isAdvancedFormatting() ? t`Preset was not deleted from server` : t`Template was not deleted from server`;
            toastr.warning(warningToast);
        }

        saveSettingsDebounced('power_user');
    });

    $(document).on('click', '[data-preset-manager-restore]', async function () {
        const apiId = $(this).data('preset-manager-restore');
        const presetManager = getPresetManager(apiId);

        if (!presetManager) {
            console.warn(`Preset Manager not found for API: ${apiId}`);
            return;
        }

        const name = presetManager.getSelectedPresetName();
        const data = await presetManager.getDefaultPreset(name);

        if (name == 'gui') {
            toastr.info(t`Cannot restore GUI preset`);
            return;
        }

        if (!data) {
            return;
        }

        if (data.isDefault) {
            if (Object.keys(data.preset).length === 0) {
                const errorToast = !presetManager.isAdvancedFormatting() ? t`Default preset cannot be restored` : t`Default template cannot be restored`;
                toastr.error(errorToast);
                return;
            }

            const confirmText = !presetManager.isAdvancedFormatting()
                ? t`Resetting a <b>default preset</b> will restore the default settings.`
                : t`Resetting a <b>default template</b> will restore the default settings.`;
            const confirm = await Popup.show.confirm(t`Are you sure?`, confirmText);
            if (!confirm) {
                return;
            }

            await presetManager.deletePreset();
            await presetManager.savePreset(name, data.preset);
            const option = presetManager.findPreset(name);
            await presetManager.selectPreset(option);
        } else {
            const confirmText = !presetManager.isAdvancedFormatting()
                ? t`Resetting a <b>custom preset</b> will restore to the last saved state.`
                : t`Resetting a <b>custom template</b> will restore to the last saved state.`;
            const confirm = await Popup.show.confirm(t`Are you sure?`, confirmText);
            if (!confirm) {
                return;
            }

            const option = presetManager.findPreset(name);
            await presetManager.selectPreset(option);
        }
    });

    $('#af_master_import').on('click', () => {
        $('#af_master_import_file').trigger('click');
    });

    $('#af_master_import_file').on('change', async function (e) {
        if (!(e.target instanceof HTMLInputElement)) {
            return;
        }
        const file = e.target.files[0];

        if (!file) {
            return;
        }

        const data = await parseJsonFile(file);
        const fileName = file.name.replace('.json', '');
        await PresetManager.performMasterImport(data, fileName);
        e.target.value = null;
    });

    $('#af_master_export').on('click', async () => {
        const data = await PresetManager.performMasterExport();

        if (!data) {
            return;
        }

        const shortDate = new Date().toISOString().split('T')[0];
        download(data, `ST-formatting-${shortDate}.json`, 'application/json');
    });
}

const solidPresetContainers = {
    context: { container: 'context_template_presets', control: 'context_template_control', selection: 'preset', object: 'power_user.context', apply: applyContextTemplate },
    instruct: { container: 'instruct_template_presets', control: 'instruct_template_control', selection: 'preset', object: 'power_user.instruct', apply: applyInstructTemplate },
    sysprompt: { container: 'sysprompt_presets', control: 'sysprompt_control', selection: 'name', object: 'power_user.sysprompt', apply: applySystemPrompt },
    kobold: { container: 'kobold_api-presets', control: 'settings_preset_control', selection: 'preset_settings', object: 'kai_settings', apply: applyKoboldPreset },
    novel: { container: 'novel_api-presets', control: 'settings_preset_novel_control', selection: 'preset_settings_novel', object: 'nai_settings', apply: applyNovelPreset },
    openai: { container: 'openai_api-presets', control: 'settings_preset_openai_control', selection: 'preset_settings_openai', object: 'oai_settings', apply: applyChatCompletionPreset },
    textgenerationwebui: { container: 'textgenerationwebui_api-presets', control: 'settings_preset_textgenerationwebui_control', selection: 'preset', object: 'textgenerationwebui_settings', apply: applyTextGenPreset },
};

/** Project server catalogs into the remaining preset modules, and apply changes through awaited backend functions. */
export function presetUi() {
    const hosts = Object.entries(solidPresetContainers).map(([family, config]) => ({
        family, id: config.control, element: document.getElementById(config.container),
    }));
    let first = true;
    let promptEnabled;
    const appliedSettings = new Map();
    /** @type {import('/ui/entry.js').StartOptions['presets']['old']} */
    const old = {
        async sync(view, reload) {
            oai_settings.bind_preset_to_connection = view.bindConnection;
            if (first || promptEnabled !== view.sysprompt.enabled) {
                settingsHashesStored(view.settingsHashes, ['power_user.sysprompt.enabled']);
                syncSystemPromptEnabled(view.sysprompt.enabled);
            }
            promptEnabled = view.sysprompt.enabled;
            for (const [family, config] of Object.entries(solidPresetContainers)) {
                const catalog = view[family];
                const manager = getPresetManager(family);
                const { presets, preset_names, settings } = manager.getPresetList();
                const selected = settings[config.selection] ?? '';
                const before = selected && !(family === 'kobold' && selected === 'gui') ? manager.getCompletionPresetByName(selected) : null;
                const incoming = catalog.presets.find(preset => preset.name === catalog.selected);
                const current = catalog.current;
                const serialized = current && JSON.stringify(current);
                const apply = current
                    ? family === reload || serialized !== appliedSettings.get(family)
                    : family === reload || !first && (selected !== catalog.selected || JSON.stringify(before ?? null) !== JSON.stringify(incoming?.data ?? null));
                presets.splice(0, presets.length, ...catalog.presets.map(preset => structuredClone(preset.data)));
                if (Array.isArray(preset_names)) preset_names.splice(0, preset_names.length, ...catalog.presets.map(preset => preset.name));
                else {
                    for (const name of Object.keys(preset_names)) delete preset_names[name];
                    catalog.presets.forEach((preset, index) => { preset_names[preset.name] = index; });
                }
                power_user.preset_order ??= {};
                power_user.preset_order[family] = catalog.presets.map(preset => preset.name);
                if (apply && (current || incoming || family === 'kobold' && catalog.selected === 'gui')) {
                    settingsHashesStored(view.settingsHashes, [config.object, ...(family === 'context' ? CONTEXT_TEMPLATE_POWER_USER_KEYS.map(key => `power_user.${key}`) : [])]);
                    await config.apply(catalog.selected, current);
                    if (current) appliedSettings.set(family, serialized);
                } else settings[config.selection] = catalog.selected;
            }
            updateBindModelTemplatesState();
            settingsHashesStored(view.settingsHashes, ['power_user.preset_order', 'oai_settings.bind_preset_to_connection']);
            first = false;
        },
        async prepareImport(family, data, name) {
            if (family === 'instruct') await checkForSystemPromptInInstructTemplate(data.name ?? name, data);
            return family === 'novel' ? convertNovelPreset(data) : data;
        },
    };
    return { hosts, old };
}
