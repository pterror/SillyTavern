import { saveSettingsDebounced } from '../script.js';
import { callGenericPopup, POPUP_TYPE } from './popup.js';
import { power_user } from './power-user.js';
import { getPresetManager } from './preset-manager.js';
import { renderTemplateAsync } from './templates.js';
import { resetScrollHeight } from './utils.js';

export let system_prompts = [];

const $enabled = $('#sysprompt_enabled');
const $content = $('#sysprompt_content');
const $postHistory = $('#sysprompt_post_history');
const $contentBlock = $('#SystemPromptBlock');

export async function loadSystemPrompts(data) {
    if (data.sysprompt !== undefined) {
        system_prompts = data.sysprompt;
    }

    toggleSystemPromptDisabledControls();

    $enabled.prop('checked', power_user.sysprompt.enabled);
    $content.val(power_user.sysprompt.content || '');
    $postHistory.val(power_user.sysprompt.post_history || '');
    if (!CSS.supports('field-sizing', 'content')) {
        await resetScrollHeight($content);
    }
}

export async function checkForSystemPromptInInstructTemplate(name, template) {
    if (!template || !name || typeof name !== 'string' || typeof template !== 'object') {
        return;
    }
    if ('system_prompt' in template && template.system_prompt) {
        const existingName = system_prompts.find(x => x.content === template.system_prompt)?.name;
        const html = await renderTemplateAsync('migrateInstructPrompt', { prompt: template.system_prompt, existing: existingName });
        const confirm = await callGenericPopup(html, POPUP_TYPE.CONFIRM);
        if (confirm) {
            const migratedName = `[Migrated] ${name}`;
            const prompt = { name: migratedName, content: template.system_prompt };
            const presetManager = getPresetManager('sysprompt');
            await presetManager.savePreset(migratedName, prompt);
            toastr.success(`System prompt "${migratedName}" has been saved.`);
        } else {
            toastr.info('System prompt has been discarded.');
        }

        delete template.system_prompt;
    }
}

function toggleSystemPromptDisabledControls() {
    $enabled.parent().find('i').toggleClass('toggleEnabled', !!power_user.sysprompt.enabled);
    $contentBlock.toggleClass('disabled', !power_user.sysprompt.enabled);
}

/** Project the server's selected prompt into the remaining text controls. */
export async function applySystemPrompt(name, current) {
    const prompt = current ?? system_prompts.find(p => p.name === name);
    if (!prompt) return;
    power_user.sysprompt.name = name;
    power_user.sysprompt.content = prompt.content || '';
    power_user.sysprompt.post_history = prompt.post_history || '';
    power_user.sysprompt.extensions = structuredClone(prompt.extensions ?? {});
    $content.val(power_user.sysprompt.content);
    $postHistory.val(power_user.sysprompt.post_history);
    if (!CSS.supports('field-sizing', 'content')) {
        await resetScrollHeight($content);
        await resetScrollHeight($postHistory);
    }
}

export function syncSystemPromptEnabled(enabled) {
    power_user.sysprompt.enabled = enabled;
    $enabled.prop('checked', enabled);
    toggleSystemPromptDisabledControls();
}

export function initSystemPrompts() {
    $enabled.on('input', function () {
        power_user.sysprompt.enabled = !!$(this).prop('checked');
        toggleSystemPromptDisabledControls();
        saveSettingsDebounced('power_user.sysprompt.enabled');
    });

    $content.on('input', function () {
        power_user.sysprompt.content = String($(this).val());
        saveSettingsDebounced('power_user.sysprompt.content');
    });

    $postHistory.on('input', function () {
        power_user.sysprompt.post_history = String($(this).val());
        saveSettingsDebounced('power_user.sysprompt.post_history');
    });
}
