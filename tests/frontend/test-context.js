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
        const script = await import('/script.js');
        const characterStore = await import('/scripts/character-store.js');
        const characterList = await import('/scripts/character-list.js');
        const generationParams = await import('/scripts/generation-params.js');
        const requestHeaders = await import('/scripts/request-headers.js');
        const events = await import('/scripts/events.js');
        const chatCompletion = await import('/scripts/chat-completion-settings.js');
        const textgen = await import('/scripts/textgen-settings.js');
        const powerUser = await import('/scripts/power-user.js');
        const popup = await import('/scripts/popup.js');
        const viewState = await import('/scripts/view-state.js');
        const newUi = await import('/scripts/new-ui.js');
        modules = {
            get newUi() { return newUi.newUi(); },
            get characters() { return characterStore.characters; },
            get onlineStatus() { return script.online_status; },
            get mainApi() { return generationParams.main_api; },
            viewStore: viewState.viewStore,
            getRequestHeaders: requestHeaders.getRequestHeaders,
            getCharacters: characterList.getCharacters,
            eventSource: events.eventSource,
            eventTypes: events.event_types,
            chatCompletionSettings: chatCompletion.oai_settings,
            textCompletionSettings: textgen.textgenerationwebui_settings,
            powerUserSettings: powerUser.power_user,
            saveSettingsDebounced: script.saveSettingsDebounced,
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
