import { textSettingsChanged } from './chat-text/surface.js';
import { saveSettingsDebounced } from '../script.js';
import { power_user } from './power-user.js';

/**
 * @type {Record<string, JQuery<HTMLElement>>} List of UI elements for reasoning settings
 * @readonly
 */
const UI = {
    $suffix: $('#reasoning_suffix'),
    $prefix: $('#reasoning_prefix'),
    $separator: $('#reasoning_separator'),
    $autoParse: $('#reasoning_auto_parse'),
    $autoExpand: $('#reasoning_auto_expand'),
    $showHidden: $('#reasoning_show_hidden'),
    $addToPrompts: $('#reasoning_add_to_prompts'),
    $maxAdditions: $('#reasoning_max_additions'),
};

export function initReasoning() {
    UI.$addToPrompts.prop('checked', power_user.reasoning.add_to_prompts);
    UI.$addToPrompts.on('change', function () {
        power_user.reasoning.add_to_prompts = !!$(this).prop('checked');
        saveSettingsDebounced('power_user.reasoning.add_to_prompts');
    });

    UI.$prefix.val(power_user.reasoning.prefix);
    UI.$prefix.on('input', function () {
        const value = String($(this).val());
        if (power_user.reasoning.prefix === value) return;
        power_user.reasoning.prefix = value;
        textSettingsChanged();
        saveSettingsDebounced('power_user.reasoning.prefix');
    });

    UI.$suffix.val(power_user.reasoning.suffix);
    UI.$suffix.on('input', function () {
        const value = String($(this).val());
        if (power_user.reasoning.suffix === value) return;
        power_user.reasoning.suffix = value;
        textSettingsChanged();
        saveSettingsDebounced('power_user.reasoning.suffix');
    });

    UI.$separator.val(power_user.reasoning.separator);
    UI.$separator.on('input', function () {
        const value = String($(this).val());
        if (power_user.reasoning.separator === value) return;
        power_user.reasoning.separator = value;
        saveSettingsDebounced('power_user.reasoning.separator');
    });

    UI.$maxAdditions.val(power_user.reasoning.max_additions);
    UI.$maxAdditions.on('input', function () {
        power_user.reasoning.max_additions = Number($(this).val());
        saveSettingsDebounced('power_user.reasoning.max_additions');
    });

    UI.$autoParse.prop('checked', power_user.reasoning.auto_parse);
    UI.$autoParse.on('change', function () {
        power_user.reasoning.auto_parse = !!$(this).prop('checked');
        saveSettingsDebounced('power_user.reasoning.auto_parse');
    });

    UI.$autoExpand.prop('checked', power_user.reasoning.auto_expand);
    UI.$autoExpand.on('change', function () {
        power_user.reasoning.auto_expand = !!$(this).prop('checked');
        saveSettingsDebounced('power_user.reasoning.auto_expand');
    });

    UI.$showHidden.prop('checked', power_user.reasoning.show_hidden);
    UI.$showHidden.on('change', function () {
        power_user.reasoning.show_hidden = !!$(this).prop('checked');
        saveSettingsDebounced('power_user.reasoning.show_hidden');
    });
}

/**
 * Writes server-resolved reasoning template values into `power_user.reasoning` and the inputs without triggering saves.
 * @param {Record<string, any>} template
 */
export function reasoningFromServer(template) {
    for (const key of ['prefix', 'suffix', 'separator']) {
        power_user.reasoning[key] = template[key] ?? '';
        UI[`$${key}`].val(power_user.reasoning[key]);
    }
    textSettingsChanged();
}
