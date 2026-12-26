import { start } from '/ui/entry.js';
import { newUi, newUiStarted, setNewUi } from './new-ui-page.js';
import { connected } from './request-headers.js';
import { uncoverSheld } from '../script.js';

/**
 * @param {{ settingsStored: () => Promise<void> }} options
 */
export function startNewUi({ settingsStored }) {
    if (newUiStarted()) return newUi();
    const element = (/** @type {string} */ id) => {
        const found = document.getElementById(id);
        if (!found) throw new Error(`startNewUi: missing container #${id}`);
        return found;
    };
    const started = start(connected, {
        tabs: { shown: uncoverSheld },
        chats: { settingsStored },
        containers: {
            backgroundLayer: element('bg1'),
            backgroundAnimation: element('background_animation_option'),
            settingsLevels: element('settings_levels'),
            ccContext: element('cc_context_fields'),
            ccSamplers: element('cc_sampler_fields'),
            ccUtility: element('cc_utility_fields'),
            ccOptions: element('cc_option_fields'),
            commonLengths: element('common_length_fields'),
            tgTop: element('tg_top_fields'),
            tgSamplers: element('tg_sampler_fields'),
            tgCfg: element('tg_cfg_fields'),
            main: element('sheld'),
            tabStrip: element('tab_strip'),
            home: element('home_tab'),
            pageTabs: element('page_tabs'),
        },
    });
    setNewUi(started);
    return started;
}

export { newUi, newUiStarted };
