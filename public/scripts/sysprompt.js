import { saveSettingsDebounced } from '../script.js';
import { power_user } from './power-user.js';
import { resetScrollHeight } from './utils.js';

const $enabled = $('#sysprompt_enabled');
const $content = $('#sysprompt_content');
const $postHistory = $('#sysprompt_post_history');
const $contentBlock = $('#SystemPromptBlock');

export async function loadSystemPrompts() {
    toggleSystemPromptDisabledControls();

    $enabled.prop('checked', power_user.sysprompt.enabled);
    $content.val(power_user.sysprompt.content || '');
    $postHistory.val(power_user.sysprompt.post_history || '');
    if (!CSS.supports('field-sizing', 'content')) {
        await resetScrollHeight($content);
    }
}

function toggleSystemPromptDisabledControls() {
    $enabled.parent().find('i').toggleClass('toggleEnabled', !!power_user.sysprompt.enabled);
    $contentBlock.toggleClass('disabled', !power_user.sysprompt.enabled);
}

/**
 * Shows the system prompt's values as the server resolves them for the window's range.
 * @param {Record<string, any>} prompt
 */
export async function sysPromptFromServer(prompt) {
    power_user.sysprompt.enabled = Boolean(prompt.enabled);
    $enabled.prop('checked', power_user.sysprompt.enabled);
    toggleSystemPromptDisabledControls();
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
