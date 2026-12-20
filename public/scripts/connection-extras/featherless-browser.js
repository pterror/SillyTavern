// Backend-specific special case: Featherless's model browser (search, class, Top/New, sort), shown on the Connection
// page for the Featherless backend only (registered as a command with `backends: ['featherless']`). It stays until a
// general mechanism gives model picks filters and details; until then nothing else should copy it.

import { POPUP_TYPE, Popup } from '../popup.js';
import { t } from '../i18n.js';
import { newUi } from '../new-ui-page.js';
import { textgenerationwebui_settings } from '../textgen-settings.js';

const MODEL_PATH = 'textgenerationwebui_settings.featherless_model';
// Rows drawn at once; a search narrows the rest.
const SHOWN = 100;

/** @type {{ id: string, model_class?: string, context_length?: number, created?: number }[]} */
let models = [];

/**
 * @param {unknown} data the Featherless status check's model list
 */
export function rememberFeatherlessModels(data) {
    if (Array.isArray(data)) models = data.filter(model => typeof model?.id === 'string');
}

/**
 * Model ids Featherless lists under `category`, or null for every model.
 * @param {string} category 'All', 'Top' or 'New'
 * @returns {Promise<Set<string> | null>}
 */
async function idsIn(category) {
    if (category === 'All') return null;
    const url = category === 'Top' ? 'https://api.featherless.ai/feather/popular' : 'https://api.featherless.ai/feather/models?sort=-created_at&perPage=20';
    const data = await (await fetch(url)).json();
    const list = category === 'Top' ? data.popular : data.items;
    return new Set((Array.isArray(list) ? list : []).map(entry => entry.id));
}

const ORDERS = {
    asc: (a, b) => a.id.localeCompare(b.id),
    desc: (a, b) => b.id.localeCompare(a.id),
    date_asc: (a, b) => (a.created ?? 0) - (b.created ?? 0),
    date_desc: (a, b) => (b.created ?? 0) - (a.created ?? 0),
};

/** Opens the browser; choosing a model sets `connection/model` and closes it. */
export async function browseFeatherlessModels() {
    if (models.length === 0) {
        toastr.info(t`Connect to Featherless first; its model list comes with the connection check.`);
        return;
    }
    const classes = [...new Set(models.map(model => model.model_class).filter(Boolean))].sort();
    const root = $(`<div class="featherless-browser flex-container flexFlowColumn">
        <div class="flex-container">
            <input class="text_pole flex1" type="search" name="search">
            <select class="text_pole" name="category"></select>
            <select class="text_pole" name="class"></select>
            <select class="text_pole" name="order"></select>
        </div>
        <div class="featherless-browser-list flex-container flexFlowColumn"></div>
    </div>`);
    root.find('[name="search"]').attr('placeholder', t`Search models...`);
    root.find('[name="category"]').append([['All', t`All`], ['Top', t`Top`], ['New', t`New`]].map(([value, text]) => new Option(text, value)));
    root.find('[name="class"]').append(new Option(t`All classes`, ''), ...classes.map(name => new Option(name, name)));
    root.find('[name="order"]').append([['asc', t`A-Z`], ['desc', t`Z-A`], ['date_desc', t`Newest`], ['date_asc', t`Oldest`]].map(([value, text]) => new Option(text, value)));
    const popup = new Popup(root, POPUP_TYPE.TEXT, '', { wide: true, large: true, okButton: t`Close` });

    const draw = async () => {
        const search = String(root.find('[name="search"]').val()).toLowerCase();
        const modelClass = String(root.find('[name="class"]').val());
        const inCategory = await idsIn(String(root.find('[name="category"]').val())).catch(error => {
            console.error('Featherless category list failed:', error);
            return null;
        });
        const shown = models
            .filter(model => model.id.toLowerCase().includes(search) && (!modelClass || model.model_class === modelClass) && (inCategory === null || inCategory.has(model.id)))
            .sort(ORDERS[String(root.find('[name="order"]').val())]);
        const list = root.find('.featherless-browser-list').empty();
        for (const model of shown.slice(0, SHOWN)) {
            const row = $('<div class="menu_button justifyLeft flexFlowColumn"></div>')
                .toggleClass('toggleEnabled', model.id === textgenerationwebui_settings.featherless_model)
                .append($('<b></b>').text(model.id))
                .append($('<small></small>').text([
                    `${t`Class`}: ${model.model_class || 'N/A'}`,
                    `${t`Context Length`}: ${model.context_length ?? '?'}`,
                    `${t`Added On`}: ${model.created ? new Date(model.created * 1000).toLocaleDateString() : '?'}`,
                ].join(' | ')));
            row.on('click', async () => {
                if (!(await newUi().settings.setValue(MODEL_PATH, model.id))) toastr.error(t`The model wasn't set.`);
                await popup.completeAffirmative();
            });
            list.append(row);
        }
        if (shown.length > SHOWN) list.append($('<small></small>').text(t`${shown.length - SHOWN} more; search to narrow them.`));
    };
    root.find('input').on('input', () => void draw());
    root.find('select').on('change', () => void draw());
    await draw();
    await popup.show();
}
