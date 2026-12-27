/**
 * Init script, runs before the page's scripts. On DOMContentLoaded it imports the app modules; then
 * `window.stTest.context()` returns live state getters and actions from them.
 */
export function installTestContext() {
    if (!location.protocol.startsWith('http') || location.pathname.startsWith('/login')) return;
    /** @type {Record<string, any> | null} */
    let modules = null;
    /** @type {unknown} */
    let failure = null;
    const load = async () => {
        const requestHeaders = await import('/scripts/request-headers.js');
        const events = await import('/scripts/events.js');
        const popup = await import('/scripts/popup.js');
        const newUi = await import('/scripts/new-ui.js');
        modules = {
            get newUi() { return newUi.newUi(); },
            getRequestHeaders: requestHeaders.getRequestHeaders,
            eventSource: events.eventSource,
            eventTypes: events.event_types,
            callGenericPopup: popup.callGenericPopup,
        };
    };
    document.addEventListener('DOMContentLoaded', () => {
        load().catch(error => {
            failure = error;
            console.error('The test context could not load:', error);
        });
    });
    window['stTest'] = {
        ready: () => modules !== null || failure !== null,
        context: () => {
            if (failure) throw new Error(`The test context could not load: ${failure}`);
            if (!modules) throw new Error('The test context is not loaded yet');
            return modules;
        },
    };
}
