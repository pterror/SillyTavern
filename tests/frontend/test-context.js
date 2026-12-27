/**
 * Init script, runs before the page's scripts. On DOMContentLoaded it imports the page's entry module; then
 * `window.stTest.context()` returns what tests reach the app through.
 */
export function installTestContext() {
    if (!location.protocol.startsWith('http') || location.pathname.startsWith('/login')) return;
    /** @type {Record<string, any> | null} */
    let modules = null;
    /** @type {unknown} */
    let failure = null;
    const load = async () => {
        const entry = await import('/ui/entry.js');
        modules = {
            get newUi() { return entry.newUi(); },
            getRequestHeaders: entry.getRequestHeaders,
            /** Settles once the page is drawn. */
            ready: entry.ready,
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
