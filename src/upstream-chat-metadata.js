import { CHAT_SETTING } from './library-codes.js';

/** Upstream's chat metadata key for the chat's locked background, a CSS `url(...)`. */
export const UPSTREAM_BACKGROUND_KEY = 'custom_background';

/** The chat state key of a chat statement of the background setting. */
export const BACKGROUND_STATEMENT_KEY = `${CHAT_SETTING}background.name`;

/** Upstream's chat metadata key for the chat's locked persona, the persona's avatar file. */
export const UPSTREAM_PERSONA_KEY = 'persona';

/** The chat state key of a chat statement of the persona in use. */
export const PERSONA_STATEMENT_KEY = `${CHAT_SETTING}user_avatar`;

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
 * The background a stored CSS `url(...)` names, as the `background.name` setting holds it: a file in the backgrounds
 * folder by its name, any other image by its path (which, unlike a background's name, holds a `/`).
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
 * Upstream chat metadata as this app keeps it: the locked background as the chat's statement of `background.name`,
 * the locked persona as its statement of the persona in use (`user_avatar`).
 * @param {Record<string, unknown>} metadata
 * @returns {Record<string, unknown>}
 */
export function fromUpstreamMetadata(metadata) {
    const {
        [UPSTREAM_BACKGROUND_KEY]: css,
        [UPSTREAM_PERSONA_KEY]: persona,
        ...rest
    } = metadata;
    const background = backgroundOfCss(css);
    return {
        ...rest,
        ...(background === null ? {} : { [BACKGROUND_STATEMENT_KEY]: background }),
        ...(typeof persona === 'string' && persona !== '' ? { [PERSONA_STATEMENT_KEY]: persona } : {}),
    };
}
