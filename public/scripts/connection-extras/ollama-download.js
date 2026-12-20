// Backend-specific special case: downloading a model into the connected Ollama server, shown on the Connection page
// for the Ollama backend only (registered as a command with `backends: ['ollama']`). It stays until a general
// mechanism exists for backend actions that take input; until then nothing else should copy it.

import { POPUP_TYPE, callGenericPopup } from '../popup.js';
import { t } from '../i18n.js';
import { newUi } from '../new-ui-page.js';
import { postCarryingSettings } from '../settings-carrier.js';
import { chatMacroScope } from '../metadata-store.js';

/** Asks for a model tag, has the server pull it into Ollama, then rechecks the connection for the new model list. */
export async function downloadOllamaModel() {
    const html = `${t`Enter a model tag, for example`} <code>llama2:latest</code>.<br>
        <a target="_blank" href="https://ollama.ai/library">${t`Library`}</a>`;
    const name = await callGenericPopup(html, POPUP_TYPE.INPUT, '', { okButton: t`Download` });
    if (!name) return;
    toastr.info(t`Download may take a while, please wait...`, t`Working on it`);
    try {
        const response = await postCarryingSettings('/api/backends/text-completions/ollama/download', { ...chatMacroScope(), name });
        if (!response.ok) throw new Error(response.statusText);
        toastr.success(t`Download complete.`);
        await newUi().settings.refreshConnection();
    } catch (error) {
        console.error('Ollama download failed:', error);
        toastr.error(t`Failed to download Ollama model. Please try again.`);
    }
}
