/** The extensions `cardSource` reads, as keys for `LibraryEngine.cardsWith`. */
export const SOURCE_KEYS = Object.freeze(['chub', 'pygmalion_id', 'github_repo', 'source_url', 'risuai', 'perchance_data'].map(key => `extensions.${key}`));

/**
 * @param {Record<string, any> | null | undefined} extensions
 * @returns {string | null}
 */
function pageOf(extensions) {
    if (!extensions) return null;
    if (extensions.chub?.full_path) return `https://chub.ai/characters/${extensions.chub.full_path}`;
    if (extensions.pygmalion_id) return `https://pygmalion.chat/${extensions.pygmalion_id}`;
    if (extensions.github_repo) return `https://github.com/${extensions.github_repo}`;
    if (extensions.source_url) return String(extensions.source_url);
    const risu = extensions.risuai?.source;
    if (Array.isArray(risu) && typeof risu[0] === 'string' && risu[0].startsWith('risurealm:')) {
        return `https://realm.risuai.net/character/${risu[0].split(':')[1]}`;
    }
    if (extensions.perchance_data?.slug) return `https://perchance.org/ai-character-chat?data=${extensions.perchance_data.slug}`;
    return null;
}

/**
 * @param {{ data?: { extensions?: Record<string, any> } } | null | undefined} card
 * @returns {string | null} the web page it was downloaded from; null if that isn't known
 */
export function cardSource(card) {
    const page = pageOf(card?.data?.extensions);
    const url = page === null ? null : URL.parse(page);
    return url && ['http:', 'https:'].includes(url.protocol) ? page : null;
}
