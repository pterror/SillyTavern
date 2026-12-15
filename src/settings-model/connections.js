import { pagePathsOf, schemaOf, settingNames } from '../../public/scripts/setting-schemas.js';

/**
 * The page's path of a source's model: a chat completion source's, or a text completion backend's.
 * @param {'openai' | 'textgenerationwebui'} family
 * @param {string} source
 * @returns {string | undefined}
 */
export function modelPathOf(family, source) {
    const part = family === 'openai' ? 'chat' : 'text';
    const name = settingNames().find(n => {
        const meta = schemaOf(n);
        return meta?.connection === part && meta.source === source && meta.model === true;
    });
    return name === undefined ? undefined : pagePathsOf(name)[0];
}
