import { POPUP_TYPE, callGenericPopup } from './popup.js';

/**
 * Opens the key settings in a popup from their button
 */
export function initKeySettings() {
    const storage = document.getElementById('key_settings_storage');
    const settings = document.getElementById('key_settings');
    document.getElementById('open_key_settings')?.addEventListener('click', () => {
        if (!storage || !settings || settings.parentElement !== storage) return;
        void callGenericPopup(settings, POPUP_TYPE.TEXT, '', {
            wide: true,
            large: true,
            leftAlign: true,
            allowVerticalScrolling: true,
            onOpen: popup => { popup.dlg.setAttribute('aria-labelledby', 'key_settings_title'); },
            onClose: () => { storage.append(settings); },
        });
    });
}
