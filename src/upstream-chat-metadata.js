import { singles } from './settings-cascade.js';
import { BACKGROUND_NAME } from '../packages/features/backgrounds/settings.js';
import { PERSONA } from '../packages/features/personas/settings.js';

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
 * Converts a CSS `url(...)` to a `background/name` value: the file name for images under `backgrounds/`, else the
 * image path. Only paths contain `/`.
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
 * Converts upstream chat metadata: `custom_background` becomes a `background/name` statement, `persona` a `persona`
 * statement; other keys stay metadata.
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
