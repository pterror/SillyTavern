import { saveSettingsDebounced } from '../script.js';
import { power_user } from './power-user.js';
import { resetScrollHeight } from './utils.js';

const $enabled = $('#sysprompt_enabled');
const $content = $('#sysprompt_content');
const $postHistory = $('#sysprompt_post_history');
// Chat completion quick-edit fields mirroring content and post_history.
const $quickContent = $('#main_prompt_quick_edit_textarea');
const $quickPostHistory = $('#jailbreak_prompt_quick_edit_textarea');
const $contentBlock = $('#SystemPromptBlock');

export async function loadSystemPrompts() {
    toggleSystemPromptDisabledControls();

    $enabled.prop('checked', power_user.sysprompt.enabled);
    $content.add($quickContent).val(power_user.sysprompt.content || '');
    $postHistory.add($quickPostHistory).val(power_user.sysprompt.post_history || '');
    if (!CSS.supports('field-sizing', 'content')) {
        await resetScrollHeight($content);
    }
}

function toggleSystemPromptDisabledControls() {
    $enabled.parent().find('i').toggleClass('toggleEnabled', !!power_user.sysprompt.enabled);
    $contentBlock.toggleClass('disabled', !power_user.sysprompt.enabled);
}

/**
 * Applies server-resolved system prompt values to power_user.sysprompt and the UI.
 * @param {Record<string, any>} prompt
 */
export async function sysPromptFromServer(prompt) {
    power_user.sysprompt.enabled = Boolean(prompt.enabled);
    $enabled.prop('checked', power_user.sysprompt.enabled);
    toggleSystemPromptDisabledControls();
    power_user.sysprompt.content = prompt.content || '';
    power_user.sysprompt.post_history = prompt.post_history || '';
    $content.add($quickContent).val(power_user.sysprompt.content);
    $postHistory.add($quickPostHistory).val(power_user.sysprompt.post_history);
    if (!CSS.supports('field-sizing', 'content')) {
        await resetScrollHeight($content);
        await resetScrollHeight($postHistory);
    }
}

export function initSystemPrompts() {
    $enabled.on('input', function () {
        power_user.sysprompt.enabled = !!$(this).prop('checked');
        toggleSystemPromptDisabledControls();
        saveSettingsDebounced('power_user.sysprompt.enabled');
    });

    $content.add($quickContent).on('input', function () {
        power_user.sysprompt.content = String($(this).val());
        $content.add($quickContent).not(this).val(power_user.sysprompt.content);
        saveSettingsDebounced('power_user.sysprompt.content');
    });

    $postHistory.add($quickPostHistory).on('input', function () {
        power_user.sysprompt.post_history = String($(this).val());
        $postHistory.add($quickPostHistory).not(this).val(power_user.sysprompt.post_history);
        saveSettingsDebounced('power_user.sysprompt.post_history');
    });
}
