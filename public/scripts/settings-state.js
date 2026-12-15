import { getRequestHeaders } from './request-headers.js';

/**
 * A setting as it resolves for this tab: its value and where it came from.
 * @typedef {object} SettingAnswer
 * @property {unknown} value
 * @property {string} level the level that supplied it (`tab`, `chat`, `bookmarks`, `character`, `world`, `device`,
 *   `user`), `default`, or `none`
 * @property {string} [place] which place of the level
 * @property {'override' | 'bundle' | 'default' | 'none'} from
 * @property {string} [bundle] the preset a `bundle` value came through
 */

/**
 * @typedef {object} SettingsOwner
 * @property {string | null} [avatar] the chat's character
 * @property {string | null} [groupId] the chat's group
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
 */
async function post(route, body) {
    const response = await fetch(`/api/settings/${route}`, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(typeof answer?.error === 'string' ? answer.error : `The settings ${route} failed (${response.status})`);
    return answer;
}

/**
 * @param {{ names?: string[], set?: unknown } & SettingsOwner} what the settings named, and every one stated whose
 *   metadata `set` (a predicate, docs/design/settings.md) covers
 * @returns {Promise<Record<string, SettingAnswer>>}
 */
export async function resolveSettings({ names = [], set = false, ...owner }) {
    return (await post('resolve', { names, set, ...ownerBody(owner) })).values;
}

/**
 * States a setting at a level, else where the cascade edits it; `undefined` takes the statement back.
 * @param {string} name
 * @param {unknown} value
 * @param {{ level?: string, place?: string } & SettingsOwner} [where]
 * @returns {Promise<SettingAnswer>}
 */
export async function stateSetting(name, value, { level, place, ...owner } = {}) {
    return (await post('state', { name, ...(value === undefined ? {} : { value }), ...(level ? { level } : {}), ...(place ? { place } : {}), ...ownerBody(owner) })).value;
}
