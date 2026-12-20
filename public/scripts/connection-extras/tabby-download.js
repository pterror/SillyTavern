// Backend-specific special case: downloading a HuggingFace model into the connected TabbyAPI server, shown on the
// Connection page for the TabbyAPI backend only (registered as a command with `backends: ['tabby']`). It stays until a
// general mechanism exists for backend actions that take input; until then nothing else should copy it.

import { POPUP_TYPE, callGenericPopup } from '../popup.js';
import { t } from '../i18n.js';
import { renderTemplateAsync } from '../templates.js';
import { postCarryingSettings } from '../settings-carrier.js';
import { chatMacroScope } from '../metadata-store.js';

/** Asks for a repo (templates/tabbyDownloader.html) and has the server download it into TabbyAPI. */
export async function downloadTabbyModel() {
    const form = $(await renderTemplateAsync('tabbyDownloader'));
    if (!(await callGenericPopup(form, POPUP_TYPE.CONFIRM, '', { okButton: t`Download`, cancelButton: t`Cancel` }))) return;
    const value = (/** @type {string} */ name) => String(form.find(`[name="${name}"]`).val() ?? '').trim();
    const repoId = value('hf_repo_id');
    if (repoId.split('/').length !== 2) {
        toastr.error(t`A HuggingFace repo ID must be formatted as Author/Name. Please try again.`);
        return;
    }
    const params = {
        repo_id: repoId,
        folder_name: value('folder_name') || undefined,
        revision: value('revision') || undefined,
        token: value('hf_token') || undefined,
    };
    for (const suffix of ['include', 'exclude']) {
        const patterns = value(`tabby_download_${suffix}`);
        if (patterns) params[suffix] = patterns.split('\n');
    }
    toastr.info(t`Downloading. Check the Tabby console for progress reports.`);
    try {
        const response = await postCarryingSettings('/api/backends/text-completions/tabby/download', { ...chatMacroScope(), ...params });
        if (response.status === 403) {
            toastr.error(t`The provided key has invalid permissions. Please use an admin key for downloading.`);
            return;
        }
        if (!response.ok) throw new Error(response.statusText);
        toastr.success(t`Download complete.`);
    } catch (error) {
        console.error('Tabby download failed:', error);
        toastr.error(t`Failed to download HuggingFace model in TabbyAPI. Please try again.`);
    }
}
