import { cardToGreetingsModel } from './greeting-list.js';
import { withSafeMacrosFilled } from './endpoints/macros.js';
import { countWithConnection } from './connection-counts.js';
import { settingsContextOf } from './settings-reads.js';
import { cardTokenTexts } from '../public/scripts/card-token-texts.js';

/**
 * A card's texts as the character editor counts them, with their safe macros filled, counted as the chosen connection
 * counts them.
 * @param {import('express').Request} request
 * @param {object} scope
 * @param {string} scope.avatar
 * @param {Record<string, any>} scope.card
 * @param {string|null} [scope.at] The node of the chat the macros are filled at.
 * @param {unknown} [scope.sentPageContext] What the page holds that the macros read.
 * @param {(texts: string[]) => Promise<{ counts: number[], tokenizer: object|null, key: string, warnings?: object[] } | null>} [count]
 *   counts the filled texts; by default as the stored settings choose the connection
 * @returns {Promise<{ avatar: string, counts: number[], tokenizer: object|null, key: string, warnings?: object[] }|null>}
 */
export async function cardTokenCounts(request, { avatar, card, at = null, sentPageContext }, count = undefined) {
    const pageContext = sentPageContext && typeof sentPageContext === 'object' ? sentPageContext : {};
    const rawTexts = cardTokenTexts(card, cardToGreetingsModel(card).greetings);
    const filled = await withSafeMacrosFilled(request, { avatar_url: avatar, at, page_macro_context: pageContext }, rawTexts);
    const counted = count ? await count(filled) : await countWithConnection(request.user.directories, await settingsContextOf(request.user.directories, { avatar, request }), filled);
    if (!counted) return null;
    return { avatar, counts: counted.counts, tokenizer: counted.tokenizer, key: counted.key, ...(counted.warnings ? { warnings: counted.warnings } : {}) };
}

/** Count just the edited greeting, independently of the write request.
 * @param {import('express').Request} request
 * @param {string} avatar
 * @param {string} text
 */
export async function greetingTokenCount(request, avatar, text) {
    const [filled] = await withSafeMacrosFilled(request, { avatar_url: avatar, page_macro_context: {} }, [text.replace(/\r\n?/g, '\n')]);
    const counted = await countWithConnection(request.user.directories, await settingsContextOf(request.user.directories, { avatar, request }), [filled]);
    return counted ? { avatar, text, count: counted.counts[0], tokenizer: counted.tokenizer, key: counted.key } : null;
}
