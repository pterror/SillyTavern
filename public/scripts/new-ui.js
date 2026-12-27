import { start } from '/ui/entry.js';
import { newUi, newUiStarted, setNewUi } from './new-ui-page.js';
import { connected } from './request-headers.js';

/** After a tab is shown: closes auto popovers. Modal dialogs are left alone; `parkTabDialogs` hides them per tab. */
function uncoverSheld() {
    for (const popover of document.querySelectorAll('[popover="auto"]:popover-open')) {
        /** @type {HTMLElement} */ (popover).hidePopover();
    }
}

export function startNewUi() {
    if (newUiStarted()) return newUi();
    const element = (/** @type {string} */ id) => {
        const found = document.getElementById(id);
        if (!found) throw new Error(`startNewUi: missing container #${id}`);
        return found;
    };
    const started = start(connected, {
        tabs: { shown: uncoverSheld },
        containers: {
            backgroundLayer: element('bg1'),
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
