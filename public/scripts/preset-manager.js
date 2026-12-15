import { newUi } from './new-ui-page.js';
import { saveSettingsDebounced } from '../script.js';
import { t } from './i18n.js';
import { POPUP_RESULT, POPUP_TYPE, Popup } from './popup.js';
import { power_user } from './power-user.js';
import { renderTemplateAsync } from './templates.js';
import { download, parseJsonFile } from './utils.js';

// Advanced Formatting's master import and export: upstream's formatting files. Each file imported becomes a preset (or
// writes into the one with its name), which is applied at the top of the window's range; an export holds each kind's
// settings as the range resolves them, named by the preset giving them.

/** @typedef {'instruct' | 'context' | 'sysprompt' | 'reasoning' | 'preset' | 'theme'} UpstreamKind */

const isPossiblyInstructData = data => data && ['name', 'input_sequence', 'output_sequence'].every(prop => Object.keys(data).includes(prop));
const isPossiblyContextData = data => data && Object.hasOwn(data, 'name') && (Object.hasOwn(data, 'story_string') || Object.hasOwn(data, 'prompt_order'));
const isPossiblySystemPromptData = data => data && ['name', 'content'].every(prop => Object.keys(data).includes(prop));
const isPossiblyTextCompletionData = data => data && ['temp', 'top_k', 'top_p', 'rep_pen'].every(prop => Object.keys(data).includes(prop));
const isPossiblyReasoningData = data => data && ['name', 'prefix', 'suffix', 'separator'].every(prop => Object.keys(data).includes(prop));
const isPossiblyStartReplyWithData = data => data && 'value' in data && 'show' in data;

/** The parts of a master file: each upstream kind's file, and Start Reply With, which is one setting. */
const masterSections = {
    instruct: { name: 'Instruct Template', isValid: isPossiblyInstructData },
    context: { name: 'Context Template', isValid: isPossiblyContextData },
    sysprompt: { name: 'System Prompt', isValid: isPossiblySystemPromptData },
    preset: { name: 'Text Completion Preset', isValid: isPossiblyTextCompletionData },
    reasoning: { name: 'Reasoning Formatting', isValid: isPossiblyReasoningData },
    srw: { name: 'Start Reply With', isValid: isPossiblyStartReplyWithData },
};

/**
 * @param {string[]} warnings what of an imported file couldn't be imported
 */
function showNotImported(warnings) {
    if (warnings.length) toastr.warning(warnings.join('\n'), t`Not imported`, { timeOut: 0, extendedTimeOut: 0, closeButton: true });
}

/**
 * Imports one upstream file as the preset with its name, and applies it.
 * @param {UpstreamKind} kind
 * @param {string} name
 * @param {Record<string, unknown>} file
 */
async function importFile(kind, name, file) {
    showNotImported(await newUi().presets.importUpstream(kind, name, file));
}

/**
 * Imports a master file, or one of upstream's single formatting files.
 * @param {any} data
 * @param {string} fileName
 * @returns {Promise<void>}
 */
async function performMasterImport(data, fileName) {
    if (!data || typeof data !== 'object') {
        toastr.error(t`Invalid data provided for master import`);
        return;
    }
    const nameOf = (/** @type {any} */ file) => (typeof file.name === 'string' && file.name.trim() !== '' ? file.name : fileName);

    // Check for legacy file imports
    if (isPossiblyInstructData(data)) {
        toastr.info(t`Importing instruct template...`, t`Instruct template detected`);
        return importFile('instruct', nameOf(data), data);
    }
    if (isPossiblyContextData(data)) {
        toastr.info(t`Importing as context template...`, t`Context template detected`);
        return importFile('context', nameOf(data), data);
    }
    if (isPossiblySystemPromptData(data)) {
        toastr.info(t`Importing as system prompt...`, t`System prompt detected`);
        return importFile('sysprompt', nameOf(data), data);
    }
    if (isPossiblyTextCompletionData(data)) {
        toastr.info(t`Importing as settings preset...`, t`Text Completion settings detected`);
        return importFile('preset', fileName, data);
    }
    if (isPossiblyReasoningData(data)) {
        toastr.info(t`Importing as reasoning template...`, t`Reasoning template detected`);
        return importFile('reasoning', nameOf(data), data);
    }

    const validSections = Object.entries(masterSections).filter(([key, section]) => key in data && section.isValid(data[key])).map(([key]) => key);
    if (validSections.length === 0) {
        toastr.error(t`No valid sections found in imported data`);
        return;
    }

    const sectionNames = Object.fromEntries(validSections.map(key => [key, { key, name: masterSections[key].name, preset: data[key]?.name || '' }]));
    const html = $(await renderTemplateAsync('masterImport', { sections: sectionNames }));
    const popup = new Popup(html, POPUP_TYPE.CONFIRM, '', { okButton: t`Import`, cancelButton: t`Cancel` });
    if (await popup.show() !== POPUP_RESULT.AFFIRMATIVE) return;

    const confirmedSections = html.find('input:checked').map((_, el) => el instanceof HTMLInputElement && el.value).get();
    if (confirmedSections.length === 0) {
        toastr.info(t`No sections selected for import`);
        return;
    }

    const importedSections = [];
    for (const section of confirmedSections) {
        const sectionData = data[section];
        if (!sectionData || !masterSections[section]) continue;
        if (section === 'srw') {
            power_user.user_prompt_bias = sectionData.value ?? '';
            $('#start_reply_with').val(power_user.user_prompt_bias);
            saveSettingsDebounced('power_user.user_prompt_bias');
        } else {
            await importFile(/** @type {UpstreamKind} */ (section), nameOf(sectionData), sectionData);
        }
        importedSections.push(masterSections[section].name);
    }

    toastr.success(t`Imported ${importedSections.length} settings: ${importedSections.join(', ')}`);
}

/**
 * Exports the parts chosen of a master file. Each file is named by the preset giving its settings, else by its kind,
 * which the user may change.
 * @returns {Promise<string | undefined>} JSON data
 */
async function performMasterExport() {
    const kinds = /** @type {UpstreamKind[]} */ (Object.keys(masterSections).filter(key => key !== 'srw'));
    const files = await newUi().presets.exportUpstream(kinds);
    const sectionNames = Object.fromEntries(Object.entries(masterSections).map(([key, section]) => [key, {
        key, name: section.name, checked: !['preset', 'srw'].includes(key), named: key !== 'srw', fileName: String(files[key]?.name ?? ''),
    }]));
    const html = $(await renderTemplateAsync('masterExport', { sections: sectionNames }));
    const popup = new Popup(html, POPUP_TYPE.CONFIRM, '', { okButton: t`Export`, cancelButton: t`Cancel` });
    if (await popup.show() !== POPUP_RESULT.AFFIRMATIVE) return;

    const confirmedSections = html.find('input[type="checkbox"]:checked').map((_, el) => el instanceof HTMLInputElement && el.value).get();
    if (confirmedSections.length === 0) {
        toastr.info(t`No sections selected for export`);
        return;
    }

    /** @type {Record<string, unknown>} */
    const data = {};
    for (const section of confirmedSections) {
        if (section === 'srw') {
            data.srw = { value: power_user.user_prompt_bias ?? '' };
            continue;
        }
        const file = files[/** @type {UpstreamKind} */ (section)];
        if (!file) continue;
        const name = String(html.find(`input[data-name-for="${section}"]`).val() ?? '').trim();
        data[section] = { ...file, name: name || file.name };
    }
    return JSON.stringify(data, null, 4);
}

export function initPresetManager() {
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

        try {
            const data = await parseJsonFile(file);
            await performMasterImport(data, file.name.replace('.json', ''));
        } catch (error) {
            toastr.error(error instanceof Error ? error.message : String(error), t`Import failed`);
        } finally {
            e.target.value = null;
        }
    });

    $('#af_master_export').on('click', async () => {
        let data;
        try {
            data = await performMasterExport();
        } catch (error) {
            toastr.error(error instanceof Error ? error.message : String(error), t`Export failed`);
            return;
        }

        if (!data) {
            return;
        }

        const shortDate = new Date().toISOString().split('T')[0];
        download(data, `ST-formatting-${shortDate}.json`, 'application/json');
    });
}
