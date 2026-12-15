import { CC_FIELDS, CC_PREFERENCE_KEYS, TC_FIELDS } from '../../public/scripts/connection-settings.js';

export const COVERED = Object.freeze({
    chat: Object.freeze([...Object.keys(CC_FIELDS), ...CC_PREFERENCE_KEYS, 'chat_completion_source']),
    text: Object.freeze([...Object.keys(TC_FIELDS), 'server_urls']),
});

/**
 * The page's path of a source's model: a chat completion source's, or a text completion backend's.
 * @param {'openai' | 'textgenerationwebui'} family
 * @param {string} source
 * @returns {string | undefined}
 */
export function modelPathOf(family, source) {
    const [object, fields] = family === 'openai' ? ['oai_settings', CC_FIELDS] : ['textgenerationwebui_settings', TC_FIELDS];
    const key = Object.entries(fields).find(([, [s, field]]) => s === source && field === 'model')?.[0];
    return key === undefined ? undefined : `${object}.${key}`;
}
