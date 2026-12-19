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
 * @typedef {object} SettingsOwner
 * @property {string | null} [avatar] character avatar of the chat
 * @property {string | null} [groupId]
 */

/**
 * @param {SettingsOwner} owner
 */
function ownerBody({ avatar = null, groupId = null } = {}) {
    return { ...(avatar ? { avatar_url: avatar } : {}), ...(groupId ? { group_id: groupId } : {}) };
}

/**
 * @param {string} route
 * @param {Record<string, unknown>} body
 * @param {string} [session] sent as `X-ST-Session` to select the tab level; omitted for the legacy page
 */
async function post(route, body, session) {
    const headers = { ...getRequestHeaders(), ...(session === undefined ? {} : { 'X-ST-Session': session }) };
    const response = await fetch(`/api/settings/${route}`, { method: 'POST', headers, body: JSON.stringify(body) });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(typeof answer?.error === 'string' ? answer.error : `The settings request failed (HTTP ${response.status}).`);
    return answer;
}

/**
 * @param {{ names?: string[], set?: unknown, session?: string } & SettingsOwner} what `names`, plus every set setting
 *   whose schema matches the `set` predicate (docs/design/settings.md)
 * @returns {Promise<Record<string, SettingAnswer>>}
 */
export async function resolveSettings({ names = [], set = false, session, ...owner }) {
    return (await post('resolve', { names, set, ...ownerBody(owner) }, session)).values;
}

/**
 * Sets a setting at `level`/`place`, or where the cascade edits it by default. `value` undefined unsets it.
 * @param {string} name
 * @param {unknown} value
 * @param {{ level?: string, place?: string, session?: string } & SettingsOwner} [where]
 * @returns {Promise<SettingAnswer>}
 */
export async function stateSetting(name, value, { level, place, session, ...owner } = {}) {
    return (await post('state', { name, ...(value === undefined ? {} : { value }), ...(level ? { level } : {}), ...(place ? { place } : {}), ...ownerBody(owner) }, session)).value;
}
