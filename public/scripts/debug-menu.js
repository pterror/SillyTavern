import { POPUP_TYPE, callGenericPopup } from './popup.js';
import { renderTemplateAsync } from './templates.js';

/** @type {{ functionId: string, name: string, description: string, func: () => unknown }[]} */
const debugFunctions = [];

/**
 * Adds a function to the debug menu.
 * @param {string} functionId Unique ID for the function.
 * @param {string} name Name of the function.
 * @param {string} description Description of the function.
 * @param {() => unknown} func Function to be executed.
 */
export function registerDebugFunction(functionId, name, description, func) {
    debugFunctions.push({ functionId, name, description, func });
}

export async function showDebugMenu() {
    const template = $(await renderTemplateAsync('debug', { functions: debugFunctions }));
    template.on('click', '[data-debug-function]', function () {
        const functionId = $(this).data('debug-function');
        const found = debugFunctions.find(each => each.functionId === functionId);
        if (found) found.func();
        else console.warn(`Debug function ${functionId} not found`);
    });
    await callGenericPopup(template, POPUP_TYPE.TEXT, '', { wide: true, large: true, allowVerticalScrolling: true });
}
