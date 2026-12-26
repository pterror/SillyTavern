import { COUNTED_FIELDS } from '@st/character-editor/protocol';
import { cardToGreetingsModel } from './greeting-list.js';
import { countWithConnection } from './connection-counts.js';
import { scopeNamesOf } from './endpoints/macros.js';
import { withV2FieldsOnTop } from './character-card-normalize.js';
import { settingsContextOf } from './settings-reads.js';
import { substituteNames } from './name-substitution.js';
import { userStore } from './user-stores.js';

/** @typedef {import('@st/character-editor/protocol').CountedField} CountedField */

/** @type {Partial<Record<CountedField, (card: Record<string, any>) => unknown>>} those that aren't on top of the card */
const ELSEWHERE = {
    system_prompt: card => card.data?.system_prompt,
    post_history_instructions: card => card.data?.post_history_instructions,
    depth_prompt: card => card.data?.extensions?.depth_prompt?.prompt,
    creator_notes: card => card.data?.creator_notes || card.creatorcomment,
};

/**
 * Token counts of a character's texts with their name macros filled, by the tokenizer of the connection the tab uses.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {{ actsFor: string, device: string | null } | null} tab
 * @param {bigint} character one that exists
 * @returns {Promise<import('@st/character-editor/protocol').Counts['counts']>}
 */
export async function cardTokenCounts(directories, tab, character) {
    const [stored] = await (await userStore(directories)).lib.cards([character]);
    if (!stored) return null;
    const card = withV2FieldsOnTop(stored);
    const { greetings } = cardToGreetingsModel(card);
    const texts = [...COUNTED_FIELDS.map(field => (ELSEWHERE[field] ?? (() => card[field]))(card)), ...greetings]
        .map(text => String(text ?? '').replace(/\r\n?/g, '\n'));
    const { names } = await scopeNamesOf(directories, { character, tab });
    const counted = await countWithConnection(directories, await settingsContextOf(directories, { character, tab }), texts.map(text => substituteNames(text, names)));
    if (!counted) return null;
    return {
        fields: /** @type {Record<CountedField, number>} */ (Object.fromEntries(COUNTED_FIELDS.map((field, i) => [field, counted.counts[i]]))),
        greetings: counted.counts.slice(COUNTED_FIELDS.length),
    };
}
