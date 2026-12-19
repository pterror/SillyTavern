import { cardToGreetingsModel } from './greeting-list.js';
import { withNamesFilled } from './endpoints/macros.js';
import { countWithConnection } from './connection-counts.js';
import { settingsContextOf } from './settings-reads.js';
import { cardTokenTexts } from '../public/scripts/card-token-texts.js';

/**
 * Token counts of the card texts the character editor shows (`cardTokenTexts`), with name macros filled, using the
 * selected connection's tokenizer.
 * @param {import('express').Request} request
 * @param {object} scope
 * @param {string} scope.avatar
 * @param {Record<string, any>} scope.card
 * @param {string|null} [scope.at] chat node whose context fills the names
 * @param {(texts: string[]) => Promise<{ counts: number[], tokenizer: object|null, key: string, warnings?: object[] } | null>} [count]
 *   counter override; default `countWithConnection` with the stored settings
 * @returns {Promise<{ avatar: string, counts: number[], tokenizer: object|null, key: string, warnings?: object[] }|null>}
 */
export async function cardTokenCounts(request, { avatar, card, at = null }, count = undefined) {
    const rawTexts = cardTokenTexts(card, cardToGreetingsModel(card).greetings);
    const filled = await withNamesFilled(request, { avatar_url: avatar, at }, rawTexts);
    const counted = count ? await count(filled) : await countWithConnection(request.user.directories, await settingsContextOf(request.user.directories, { avatar, request }), filled);
    if (!counted) return null;
    return { avatar, counts: counted.counts, tokenizer: counted.tokenizer, key: counted.key, ...(counted.warnings ? { warnings: counted.warnings } : {}) };
}

/**
 * Counts one edited greeting, independent of the write request.
 * @param {import('express').Request} request
 * @param {string} avatar
 * @param {string} text
 */
export async function greetingTokenCount(request, avatar, text) {
    const [filled] = await withNamesFilled(request, { avatar_url: avatar }, [text.replace(/\r\n?/g, '\n')]);
    const counted = await countWithConnection(request.user.directories, await settingsContextOf(request.user.directories, { avatar, request }), [filled]);
    return counted ? { avatar, text, count: counted.counts[0], tokenizer: counted.tokenizer, key: counted.key } : null;
}
