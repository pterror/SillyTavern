'use strict';

import { saveSettingsDebounced } from '../script.js';
import { power_user } from './power-user.js';
import { resetScrollHeight } from './utils.js';

import { instructControls as controls, migrateInstructModeSettings } from './formatting-template-fields.js';

/**
 * Applies server-resolved instruct values (for this window's range) to `power_user.instruct` and the controls without
 * triggering save handlers.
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
 * Populates the instruct mode controls from `power_user.instruct`.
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
