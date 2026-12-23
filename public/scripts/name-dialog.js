import { t } from './i18n.js';
import { Popup, POPUP_RESULT, POPUP_TYPE } from './popup.js';
import { uuidv4 } from './utils.js';

/**
 * @param {Response|null} response a failed response; null when the request got none
 * @returns {Promise<string|null>} the reason in its body, if any
 */
export async function refusalOf(response) {
    const body = await response?.json().catch(() => null);
    return typeof body?.reason === 'string' ? body.reason : null;
}

/**
 * @param {string|null} reason from `refusalOf`
 * @param {string} otherwise shown for any reason but a taken name
 * @returns {string}
 */
export function nameRefusal(reason, otherwise) {
    return reason === 'name taken' ? t`This chat already has a bookmark with that name.` : otherwise;
}

/**
 * Asks for a name. The dialog stays open with what was typed until the name is saved or the dialog is cancelled.
 * @param {object} p
 * @param {string} p.title
 * @param {string} [p.value]
 * @param {string} [p.placeholder]
 * @param {(name: string) => Promise<string|null>} p.save Gets the trimmed name, '' for an empty field. Resolves to
 *   null to close the dialog, else to the message to show at the field.
 * @returns {Promise<boolean>} false when cancelled
 */
export async function askName({ title, value = '', placeholder = '', save }) {
    const id = `name-${uuidv4()}`;
    const heading = document.createElement('h3');
    heading.id = `${id}-title`;
    heading.textContent = title;
    const problem = document.createElement('div');
    problem.id = `${id}-problem`;
    problem.className = 'text_danger';
    problem.setAttribute('role', 'alert');

    let saving = false;
    let saved = false;
    const popup = new Popup(heading, POPUP_TYPE.TEXT, '', {
        okButton: t`Save`,
        cancelButton: t`Cancel`,
        customInputs: [{ id, label: t`Name`, type: 'text', defaultState: value, autoFocus: true }],
        onClosing: async ({ result }) => {
            if (saving) return false;
            if (saved || result !== POPUP_RESULT.AFFIRMATIVE) return true;
            saving = true;
            const message = await save(field.value.trim()).finally(() => { saving = false; });
            saved = message === null;
            if (message !== null) {
                problem.textContent = message;
                field.setAttribute('aria-invalid', 'true');
                field.focus();
            }
            return saved;
        },
    });
    const field = /** @type {HTMLInputElement} */ (popup.dlg.querySelector(`#${id}`));
    field.placeholder = placeholder;
    field.autocomplete = 'off';
    field.setAttribute('aria-describedby', problem.id);
    field.addEventListener('input', () => {
        problem.textContent = '';
        field.removeAttribute('aria-invalid');
    });
    // The popup ignores Enter in a field when Enter doesn't send messages; a name has only one line
    field.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        void popup.completeAffirmative();
    });
    popup.inputControls.append(problem);
    popup.dlg.setAttribute('aria-labelledby', heading.id);
    await popup.show();
    return saved;
}
