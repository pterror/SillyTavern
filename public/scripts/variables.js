import { saveSettingsDebounced } from '../script.js';
import { chat_metadata } from './chat-state.js';
import { extension_settings } from './extension-settings.js';
import { saveMetadataDebounced } from './metadata-store.js';
import { convertValueType } from './utils.js';
import { createVariableScope } from './variable-store.js';
import { setGlobalVariablesListener } from './chat-store.js';

export const localVariables = createVariableScope(() => (chat_metadata.variables ??= {}), { changed: saveMetadataDebounced, convert: convertValueType });
export const globalVariables = createVariableScope(() => (extension_settings.variables.global ??= {}), { changed: () => saveSettingsDebounced('extension_settings'), convert: convertValueType });

/**
 * Takes the server's changes to global variables into the page's settings.
 */
export function initVariables() {
    setGlobalVariablesListener(({ set, unset }) => {
        const values = (extension_settings.variables.global ??= {});
        for (const [name, value] of Object.entries(set ?? {})) values[name] = value;
        for (const name of Array.isArray(unset) ? unset : []) delete values[name];
        saveSettingsDebounced('extension_settings');
    });
}
