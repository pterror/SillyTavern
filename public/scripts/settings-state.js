import { getRequestHeaders } from './request-headers.js';

/**
 * A setting resolved for this tab, with its source.
 * @typedef {object} SettingAnswer
 * @property {unknown} value
 * @property {string} level `tab`, `chat`, `bookmarks`, `character`, `world`, `device`, `user`, `default` or `none`
 * @property {string} [place] the place within `level` (e.g. a chat id)
 * @property {'override' | 'bundle' | 'default' | 'none'} from
 * @property {string} [bundle] preset name when `from` is `bundle`
 */

/**
 * @param {string} route
 * @param {Record<string, unknown>} body
 */
async function post(route, body) {
    const response = await fetch(`/api/settings/${route}`, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(typeof answer?.error === 'string' ? answer.error : `The settings request failed (HTTP ${response.status}).`);
    return answer;
}

/**
 * @param {{ names?: string[], set?: unknown }} what `names`, plus every set setting whose schema matches the `set`
 *   predicate
 * @returns {Promise<Record<string, SettingAnswer>>}
 */
export async function resolveSettings({ names = [], set = false }) {
    return (await post('resolve', { names, set })).values;
}

/**
 * Sets a setting where the cascade edits it by default. `value` undefined unsets it.
 * @param {string} name
 * @param {unknown} value
 * @returns {Promise<SettingAnswer>}
 */
export async function stateSetting(name, value) {
    return (await post('state', { name, ...(value === undefined ? {} : { value }) })).value;
}
