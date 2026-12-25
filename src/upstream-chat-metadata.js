/**
 * @param {string} text
 * @param {(text: string) => string} decode
 */
function decoded(text, decode) {
    try {
        return decode(text);
    } catch {
        return text;
    }
}

/**
 * Converts the CSS `url(...)` of a chat's locked background in upstream's metadata to a `background/name` value: the
 * file name for images under `backgrounds/`, else the image path. Only paths contain `/`.
 * @param {unknown} css
 * @returns {string | null}
 */
export function backgroundOfCss(css) {
    const url = /^url\(["']?(.*?)["']?\)$/.exec(typeof css === 'string' ? css : '')?.[1];
    if (url === undefined || url === '') return null;
    const system = /^\/?backgrounds\/(.+)$/.exec(url)?.[1];
    return system !== undefined ? decoded(system, decodeURIComponent) : decoded(url, decodeURI);
}

/**
 * @param {string} background as `backgroundOfCss` gives it
 * @returns {string}
 */
export const cssOfBackground = background => `url("${background.includes('/') ? encodeURI(background) : `backgrounds/${encodeURIComponent(background)}`}")`;
