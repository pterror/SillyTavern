import { TYPE } from '../library-codes.js';
import { buildConnectApiMap } from '../../public/scripts/connect-api-map.js';
import { chat_completion_sources } from '../../public/scripts/chat-completion-defaults.js';
import { textgen_types } from '../../public/scripts/textgen-types.js';
import { draft, without } from './entity-draft.js';

const API_NAMES = Object.entries(buildConnectApiMap(textgen_types, chat_completion_sources));

const FAMILY_OF_SELECTED = Object.freeze({ openai: 'openai', textgenerationwebui: 'textgenerationwebui', kobold: 'kobold', novel: 'novel', koboldhorde: 'horde' });

/**
 * @param {string} api
 * @returns {string | undefined}
 */
export function connectionTypeOfApi(api) {
    const entry = API_NAMES.find(([name]) => name === api)?.[1];
    if (!entry) return undefined;
    const family = FAMILY_OF_SELECTED[entry.selected];
    const name = entry.source ?? entry.type;
    return name ? `${family}:${name}` : family;
}

/**
 * @param {string} type
 */
export function apiOfConnectionType(type) {
    return API_NAMES.find(([name]) => connectionTypeOfApi(name) === type)?.[0];
}

/** @typedef {import('./entity-draft.js').EntityDraft} EntityDraft */

/**
 * @param {string} key
 * @param {Set<string>} seen
 * @param {string} what
 * @param {string[]} warnings
 */
function uniqueKey(key, seen, what, warnings) {
    let unique = key;
    for (let n = 2; seen.has(unique); n++) unique = `${key} #${n}`;
    if (unique !== key) warnings.push(`${what} ${JSON.stringify(key)} is repeated; kept as ${JSON.stringify(unique)}`);
    seen.add(unique);
    return unique;
}

/**
 * @param {Record<string, any>[]} proxies
 * @param {Record<string, any> | undefined} selected
 * @returns {{ proxies: EntityDraft[], selected: string | undefined, warnings: string[] }}
 */
export function proxiesFromUpstream(proxies, selected) {
    /** @type {string[]} */
    const warnings = [];
    const seen = new Set();
    const drafts = (Array.isArray(proxies) ? proxies : []).map(proxy => draft(
        TYPE.proxy, uniqueKey(String(proxy?.name ?? ''), seen, 'proxy', warnings), without(proxy ?? {}, ['name']),
    ));
    let selectedKey;
    if (selected && typeof selected === 'object') {
        const same = drafts.find(proxy => proxy.key === selected.name && JSON.stringify(proxy.values) === JSON.stringify(without(selected, ['name'])));
        if (same) {
            selectedKey = same.key;
        } else {
            selectedKey = uniqueKey(String(selected.name ?? ''), seen, 'proxy', warnings);
            warnings.push(`the selected proxy ${JSON.stringify(selected.name)} isn't one of the saved ones; kept as ${JSON.stringify(selectedKey)}`);
            drafts.push(draft(TYPE.proxy, selectedKey, without(selected, ['name'])));
        }
    }
    return { proxies: drafts, selected: selectedKey, warnings };
}

/**
 * @param {EntityDraft[]} proxies
 * @param {string | undefined} selected
 * @returns {{ proxies: Record<string, unknown>[], selected_proxy: Record<string, unknown> | undefined }}
 */
export function proxiesToUpstream(proxies, selected) {
    const entries = proxies.map(proxy => ({ name: proxy.key, ...proxy.values }));
    return { proxies: entries, selected_proxy: entries.find(entry => entry.name === selected) };
}

/**
 * @param {Record<string, any>[]} servers
 * @returns {{ servers: EntityDraft[], warnings: string[] }}
 */
export function serverHistoryFromUpstream(servers) {
    /** @type {string[]} */
    const warnings = [];
    const seen = new Set();
    const drafts = (Array.isArray(servers) ? servers : []).map((server) => {
        const keyed = typeof server?.label === 'string' && typeof server?.url === 'string' && !/\s/.test(server.url);
        const key = uniqueKey(keyed ? `${server.label} ${server.url}` : JSON.stringify(server), seen, 'server history entry', warnings);
        return draft(TYPE.serverHistory, key, keyed && key === `${server.label} ${server.url}` ? without(server, ['label', 'url']) : { ...server });
    });
    return { servers: drafts, warnings };
}

/**
 * The server history with a connection to a server recorded: the entry of its label and URL, else a new one last,
 * connected at `at`.
 * @param {EntityDraft[]} servers in their order
 * @param {string} label
 * @param {string} url
 * @param {number} at milliseconds since the epoch
 * @returns {EntityDraft[]}
 */
export function withServerConnected(servers, label, url, at) {
    const upstream = serverHistoryToUpstream(servers);
    const found = upstream.findIndex(server => server.label === label && server.url === url);
    if (found !== -1) return servers.map((server, i) => (i === found ? { ...server, values: { ...server.values, lastConnection: at } } : server));
    const { servers: [added] } = serverHistoryFromUpstream([{ label, url, lastConnection: at }]);
    return [...servers.filter(server => server.key !== added.key), added];
}

/**
 * @param {EntityDraft[]} servers
 * @returns {Record<string, unknown>[]}
 */
export function serverHistoryToUpstream(servers) {
    return servers.map((server) => {
        if (Object.hasOwn(server.values, 'url')) return { ...server.values };
        const at = server.key.lastIndexOf(' ');
        return { label: server.key.slice(0, at), url: server.key.slice(at + 1), ...server.values };
    });
}
