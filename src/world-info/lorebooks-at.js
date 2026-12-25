/**
 * Which lorebooks are read at a point of a history. Everything that matches entries against a chat, or names in it,
 * asks here.
 */
import { characterLinks, LINKS } from '../character-links.js';
import { LOREBOOK, heldUnder, linkedLorebook } from '../held.js';
import { TYPE } from '../library-codes.js';
import { presentIds } from '../present.js';
import { bookKey } from '../world-info-keys.js';

/** Whether a character who speaks without being present brings its lorebooks. */
const ABSENT_SPEAKER_BRINGS_LOREBOOKS = false;

/**
 * Lorebooks by why they are read. Each is in one group only, the first of: selected, held, played, present.
 * @typedef {object} Lorebooks
 * @property {bigint[]} selected chosen in the settings
 * @property {bigint[]} held in use at the point
 * @property {bigint[]} played those of the character the user plays
 * @property {bigint[]} present those of the characters present, muted ones too, in order
 */

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {bigint[]} characters
 * @returns {Promise<bigint[][]>} per character
 */
async function linkedBy(lib, characters) {
    const stored = characters.length ? await lib.entities(characters, { fields: [], lists: [LINKS] }) : [];
    return stored.map(e => {
        if (!e || e.type !== TYPE.character || e.binned) return [];
        const { main, extras } = characterLinks(e);
        return main === null ? extras : [main, ...extras];
    });
}

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {import('../held.js').Point | null} point null: text generated outside a chat, where nothing is held and nobody is present
 * @param {{ selected?: string[], played?: bigint | null, speaker?: bigint | null }} [o] `selected`: names of lorebooks, as
 *   the setting has them; `played`: the character the user plays
 * @returns {Promise<Lorebooks>}
 */
export async function lorebooksAt(lib, point, { selected = [], played = null, speaker = null } = {}) {
    const keys = [...new Set(selected.map(bookKey).filter(key => key !== ''))];
    const [chosen, linked, people] = await Promise.all([
        keys.length ? lib.ids(TYPE.book, keys) : [],
        point === null ? [] : heldUnder(lib.store, point, LOREBOOK),
        point === null ? [] : presentIds(lib.store, point),
    ]);
    const present = people.map(person => person.id);
    if (ABSENT_SPEAKER_BRINGS_LOREBOOKS && speaker !== null && !present.includes(speaker)) present.push(speaker);
    const [ofPlayed, ofPresent] = await Promise.all([linkedBy(lib, played === null ? [] : [played]), linkedBy(lib, present)]);

    const groups = [chosen, linked.map(({ json }) => linkedLorebook(json)), ofPlayed.flat(), ofPresent.flat()]
        .map(ids => /** @type {bigint[]} */ (ids.filter(id => id !== null)));
    const all = groups.flat();
    /** @type {({ id: bigint, defined: boolean } | null)[]} */
    const resolved = all.length ? await lib.store.worldQuery('resolved', { ids: all }) : [];
    /** @type {Set<bigint>} */
    const seen = new Set();
    let next = 0;
    const [selectedBooks, held, playedBooks, presentBooks] = groups.map(group => group.flatMap(() => {
        const book = resolved[next++];
        if (!book?.defined || seen.has(book.id)) return [];
        seen.add(book.id);
        return [book.id];
    }));
    return { selected: selectedBooks, held, played: playedBooks, present: presentBooks };
}

/**
 * @param {Lorebooks} lorebooks
 * @returns {bigint[]}
 */
export const everyLorebook = ({ selected, held, played, present }) => [...held, ...played, ...selected, ...present];
