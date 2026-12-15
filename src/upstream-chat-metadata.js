import { singles } from './settings-cascade.js';
import { BACKGROUND_NAME } from '../packages/areas/backgrounds/settings.js';
import { PERSONA } from '../packages/areas/personas/settings.js';

/** Upstream's chat metadata key for the chat's locked background, a CSS `url(...)`. */
export const UPSTREAM_BACKGROUND_KEY = 'custom_background';

/** Upstream's chat metadata key for the chat's locked persona, the persona's avatar file. */
export const UPSTREAM_PERSONA_KEY = 'persona';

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
 * The background a stored CSS `url(...)` names, as the `background/name` setting holds it: a file in the backgrounds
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
 * Upstream chat metadata as this app keeps it: the locked background as the chat's statement of `background/name`,
 * the locked persona as its statement of the persona in use (`persona`), and the rest as metadata.
 * @param {Record<string, unknown>} metadata
 * @returns {{ metadata: Record<string, unknown>, statements: import('./settings-cascade.js').Statement[] }}
 */
export function fromUpstreamMetadata(metadata) {
    const {
        [UPSTREAM_BACKGROUND_KEY]: css,
        [UPSTREAM_PERSONA_KEY]: persona,
        ...rest
    } = metadata;
    const background = backgroundOfCss(css);
    return {
        metadata: rest,
        statements: singles({
            [BACKGROUND_NAME.name]: background ?? undefined,
            [PERSONA.name]: typeof persona === 'string' && persona !== '' ? persona : undefined,
        }),
    };
}
