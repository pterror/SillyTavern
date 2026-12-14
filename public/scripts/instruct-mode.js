'use strict';

import { saveSettingsDebounced } from '../script.js';
import { power_user } from './power-user.js';
import { resetScrollHeight } from './utils.js';

/**
 * @type {InstructSettings[]} Instruct mode presets.
 */
export let instruct_presets = [];

import { instructControls as controls, migrateInstructModeSettings } from './formatting-template-fields.js';
export { names_behavior_types } from './formatting-template-fields.js';

/** Project applied server settings without firing selection or save handlers. */
export async function applyInstructTemplate(name, current) {
    const settings = structuredClone(current ?? instruct_presets.find(preset => preset.name === name));
    if (!settings) return;
    migrateInstructModeSettings(settings);
    Object.assign(power_user.instruct, settings, { preset: name });
    for (const control of controls) {
        const element = $(`#${control.id}`);
        if (control.isCheckbox) element.prop('checked', power_user.instruct[control.property]);
        else element.val(power_user.instruct[control.property]);
        showEmptySequence(control);
        if (!CSS.supports('field-sizing', 'content') && element.is('textarea')) await resetScrollHeight(element);
    }
    $('#instruct_enabled').parent().find('i').toggleClass('toggleEnabled', !!power_user.instruct.enabled);
    $('#instructSettingsBlock, #InstructSequencesColumn').toggleClass('disabled', !power_user.instruct.enabled);
    updateSystemSequenceControls(power_user.instruct.system_same_as_user);
}

/**
 * @param {{ id: string, property: string, canBeEmpty?: boolean }} control
 */
function showEmptySequence(control) {
    if (control.canBeEmpty) $(`#${control.id}_empty`).prop('checked', instructValues()[control.property] === null);
}

/** @returns {Record<string, unknown>} */
function instructValues() {
    return power_user.instruct;
}

function updateSystemSequenceControls(state) {
    $('#instruct_system_sequence_block, #instruct_system_suffix_block').toggleClass('disabled', !!state);
    $('#instruct_system_sequence, #instruct_system_suffix').prop('readOnly', !!state);
}
/**
 * Loads instruct mode settings from the given data object.
 * @param {object} data Settings data object.
 */
export async function loadInstructMode(data) {
    if (data.instruct !== undefined) {
        instruct_presets = data.instruct;
    }

    migrateInstructModeSettings(power_user.instruct);

    $('#instruct_enabled').parent().find('i').toggleClass('toggleEnabled', !!power_user.instruct.enabled);
    $('#instructSettingsBlock, #InstructSequencesColumn').toggleClass('disabled', !power_user.instruct.enabled);

    controls.forEach(control => {
        const $element = $(`#${control.id}`);

        if (control.isCheckbox) {
            $element.prop('checked', power_user.instruct[control.property]);
        } else if ($element.is('select')) {
            const value = power_user.instruct[control.property];
            $element.val(value);
            $element.filter(`[value="${value}"]`).prop('checked', true);
        } else {
            $element.val(power_user.instruct[control.property]);
        }
        showEmptySequence(control);

        $element.on('input', async function () {
            const value = control.isCheckbox ? !!$(this).prop('checked') : $(this).val();
            if (power_user.instruct[control.property] === value) {
                return;
            }
            power_user.instruct[control.property] = value;
            showEmptySequence(control);
            if (!CSS.supports('field-sizing', 'content') && $(this).is('textarea')) {
                await resetScrollHeight($(this));
            }
            saveSettingsDebounced('power_user.instruct');
        });

        if (control.trigger) {
            $element.trigger('input');
        }

        if (control.canBeEmpty) {
            $(`#${control.id}_empty`).on('input', function () {
                instructValues()[control.property] = $(this).prop('checked') ? null : '';
                $element.val('');
                saveSettingsDebounced('power_user.instruct');
            });
        }
    });
}

jQuery(() => {
    $('#instruct_system_same_as_user').on('input', function () {
        updateSystemSequenceControls($(this).prop('checked'));
    });

    $('#instruct_enabled').on('change', function () {
        $('#instruct_enabled').parent().find('i').toggleClass('toggleEnabled', !!power_user.instruct.enabled);
        $('#instructSettingsBlock, #InstructSequencesColumn').toggleClass('disabled', !power_user.instruct.enabled);
    });

    if (!CSS.supports('field-sizing', 'content')) {
        $('#InstructSequencesColumn details').on('toggle', function () {
            if ($(this).prop('open')) {
                resetScrollHeight($(this).find('textarea'));
            }
        });
    }
});
