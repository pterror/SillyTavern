import { pagePathsOf, schemaOf, settingAtPage, settingNames } from './setting-schemas.js';

// The settings of a connection: which API and source or backend, each one's model, server and options, each a setting
// of its own (its `connection` metadata says which part). The server maps the page's paths with these.

/** The text completion backends' server addresses, by backend: upstream's map, of which the setting
 * `connection/text/url` is the backend in use's. */
export const SERVER_URLS = 'textgenerationwebui_settings.server_urls';

/**
 * Our name of the connection setting a page's path holds, if it holds one.
 * @param {string} path
 * @returns {string | undefined}
 */
export function connectionIdOf(path) {
    const name = settingAtPage(path);
    return name !== undefined && schemaOf(name)?.connection !== undefined ? name : undefined;
}

/**
 * The settings of a connection a page's settings leave out, as their defaults give them, by the page's path.
 * @returns {[string, unknown][]}
 */
export function connectionDefaults() {
    return settingNames().flatMap(name => {
        const meta = schemaOf(name);
        if (meta?.connection === undefined || meta.default === undefined) return [];
        return pagePathsOf(name).map(path => /** @type {[string, unknown]} */ ([path, meta.default]));
    });
}
