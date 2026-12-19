import { setViewState, viewState } from './view-state.js';
import { refreshCharInfoTabDimming } from './char-info-tab-dimming.js';
import { CHAR_INFO_TAB } from './settings.js';

const OPEN_TAB = CHAR_INFO_TAB.name;
const RADIO = '#charInfoTabs > .tab-title > input[name="charInfoTabs_tab"]';

export function initCharInfoTab() {
    document.getElementById('charInfoTabs')?.addEventListener('change', (event) => {
        const radio = event.target;
        if (radio instanceof HTMLInputElement && radio.matches(RADIO) && radio.checked) setViewState(OPEN_TAB, radio.value);
    });
}

/** Checks the charInfoTabs radio saved in view state. Call once settings have loaded. */
export function showCharInfoTab() {
    const value = viewState(OPEN_TAB, null);
    if (typeof value !== 'string') return;
    const radio = [...document.querySelectorAll(RADIO)].find(r => r instanceof HTMLInputElement && r.value === value);
    if (!(radio instanceof HTMLInputElement) || radio.checked) return;
    radio.checked = true;
    refreshCharInfoTabDimming();
}
