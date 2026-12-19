/**
 * Lazy loader for ./editor.js, so CodeMirror isn't loaded until the first editor opens.
 */

/** @type {import('./editor.js').EditorPage | undefined} */
let page;

/** @type {Promise<typeof import('./editor.js')> | undefined} */
let loading;

/** @type {typeof import('./editor.js') | undefined} */
let loaded;

/**
 * @param {import('./editor.js').EditorPage} dependencies
 */
export function initChatEditors(dependencies) {
    page = dependencies;
}

/**
 * @returns {Promise<typeof import('./editor.js')>} initialized with the dependencies from `initChatEditors`
 */
export function loadChatEditor() {
    loading ??= import('./editor.js').then((module) => {
        if (page) module.initChatEditors(page);
        loaded = module;
        return module;
    });
    return loading;
}

/** @returns {typeof import('./editor.js') | undefined} undefined until `loadChatEditor` resolves */
export function loadedChatEditor() {
    return loaded;
}
