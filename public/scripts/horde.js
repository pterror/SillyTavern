import { pageDefaults } from './setting-schemas.js';
import { strictContainer } from './strict-settings.js';

export let horde_settings = strictContainer('horde_settings', pageDefaults('horde_settings'));

export function loadHordeSettings(settings) {
    if (settings.horde_settings) {
        Object.assign(horde_settings, settings.horde_settings);
    }
}
