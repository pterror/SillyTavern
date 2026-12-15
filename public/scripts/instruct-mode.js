'use strict';

import { saveSettingsDebounced } from '../script.js';
import { power_user } from './power-user.js';
import { resetScrollHeight } from './utils.js';

import { instructControls as controls, migrateInstructModeSettings } from './formatting-template-fields.js';

/**
 * Shows the instruct template's values as the server resolves them for the window's range, firing no save handlers.
 * @param {Record<string, any>} values
 */
export async function instructFromServer(values) {
    const settings = structuredClone(values);
    migrateInstructModeSettings(settings);
    Object.assign(power_user.instruct, settings);
    for (const control of controls) {
        const element = $(`#${control.id}`);
        if (control.isCheckbox) element.prop('checked', power_user.instruct[control.property]);
        else element.val(power_user.instruct[control.property]);
        if (!CSS.supports('field-sizing', 'content') && element.is('textarea')) await resetScrollHeight(element);
    }
}

/**
 * Shows the instruct mode settings the page loaded.
 */
export async function loadInstructMode() {
    migrateInstructModeSettings(power_user.instruct);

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

        $element.on('input', async function () {
            const value = control.isCheckbox ? !!$(this).prop('checked') : $(this).val();
            if (power_user.instruct[control.property] === value) {
                return;
            }
            power_user.instruct[control.property] = value;
            if (!CSS.supports('field-sizing', 'content') && $(this).is('textarea')) {
                await resetScrollHeight($(this));
            }
            saveSettingsDebounced('power_user.instruct');
        });

        if (control.trigger) {
            $element.trigger('input');
        }
    });
}

jQuery(() => {
    if (!CSS.supports('field-sizing', 'content')) {
        $('#InstructSequencesColumn details').on('toggle', function () {
            if ($(this).prop('open')) {
                resetScrollHeight($(this).find('textarea'));
            }
        });
    }
});
