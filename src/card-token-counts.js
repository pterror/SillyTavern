import { cardToGreetingsModel } from './greeting-list.js';
import { withNamesFilled } from './endpoints/macros.js';
import { countWithConnection } from './connection-counts.js';
import { settingsContextOf } from './settings-reads.js';
import { cardTokenTexts } from '../public/scripts/card-token-texts.js';

/**
 * Token counts of the card texts the character editor shows (`cardTokenTexts`), with name macros filled, using the
 * selected connection's tokenizer.
 * @param {import('express').Request} request
 * @param {object} of
 * @param {bigint} of.character
 * @param {Record<string, any>} of.card
 * @param {string|null} [of.at] chat node whose context fills the names
 * @param {(texts: string[]) => Promise<{ counts: number[], tokenizer: object|null, key: string, warnings?: object[] } | null>} [count]
 *   counter override; default `countWithConnection` with the stored settings
 * @returns {Promise<{ character: string, counts: number[], tokenizer: object|null, key: string, warnings?: object[] }|null>}
 */
export async function cardTokenCounts(request, { character, card, at = null }, count = undefined) {
    const { directories } = request.user;
    const filled = await withNamesFilled(request, { character: String(character), at }, cardTokenTexts(card, cardToGreetingsModel(card).greetings));
    const counted = count ? await count(filled) : await countWithConnection(directories, await settingsContextOf(directories, { character, request }), filled);
    if (!counted) return null;
    return { character: String(character), counts: counted.counts, tokenizer: counted.tokenizer, key: counted.key, ...(counted.warnings ? { warnings: counted.warnings } : {}) };
}
