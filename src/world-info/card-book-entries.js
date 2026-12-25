import { newWorldInfoEntryDefinition } from '../../public/scripts/world-info-entry-defaults.js';
import { world_info_position } from './result-bucketing.js';

const fallback = (/** @type {string} */ field) => newWorldInfoEntryDefinition[field].default;

/**
 * Where a card's entry has each field of a lorebook's entry, and what it is without it, as upstream imports it. `disable` is
 * `!enabled`.
 * @type {ReadonlyMap<string, { path: string[], fallback: (card: Record<string, any>) => unknown }>}
 */
const CARD_FIELDS = new Map(Object.entries({
    key: { path: ['keys'], fallback: () => [] },
    keysecondary: { path: ['secondary_keys'], fallback: () => [] },
    comment: { path: ['comment'], fallback: () => '' },
    content: { path: ['content'], fallback: () => undefined },
    constant: { path: ['constant'], fallback: () => false },
    selective: { path: ['selective'], fallback: () => false },
    order: { path: ['insertion_order'], fallback: () => undefined },
    position: { path: ['extensions', 'position'], fallback: card => (card.position === 'before_char' ? world_info_position.before : world_info_position.after) },
    excludeRecursion: { path: ['extensions', 'exclude_recursion'], fallback: () => false },
    preventRecursion: { path: ['extensions', 'prevent_recursion'], fallback: () => false },
    delayUntilRecursion: { path: ['extensions', 'delay_until_recursion'], fallback: () => false },
    disable: { path: ['enabled'], fallback: () => true },
    displayIndex: { path: ['extensions', 'display_index'], fallback: () => undefined },
    probability: { path: ['extensions', 'probability'], fallback: () => 100 },
    useProbability: { path: ['extensions', 'useProbability'], fallback: () => true },
    depth: { path: ['extensions', 'depth'], fallback: () => fallback('depth') },
    selectiveLogic: { path: ['extensions', 'selectiveLogic'], fallback: () => fallback('selectiveLogic') },
    outletName: { path: ['extensions', 'outlet_name'], fallback: () => '' },
    group: { path: ['extensions', 'group'], fallback: () => '' },
    groupOverride: { path: ['extensions', 'group_override'], fallback: () => false },
    groupWeight: { path: ['extensions', 'group_weight'], fallback: () => fallback('groupWeight') },
    scanDepth: { path: ['extensions', 'scan_depth'], fallback: () => null },
    caseSensitive: { path: ['extensions', 'case_sensitive'], fallback: () => null },
    matchWholeWords: { path: ['extensions', 'match_whole_words'], fallback: () => null },
    useGroupScoring: { path: ['extensions', 'use_group_scoring'], fallback: () => null },
    automationId: { path: ['extensions', 'automation_id'], fallback: () => '' },
    role: { path: ['extensions', 'role'], fallback: () => fallback('role') },
    vectorized: { path: ['extensions', 'vectorized'], fallback: () => false },
    sticky: { path: ['extensions', 'sticky'], fallback: () => null },
    cooldown: { path: ['extensions', 'cooldown'], fallback: () => null },
    delay: { path: ['extensions', 'delay'], fallback: () => null },
    matchPersonaDescription: { path: ['extensions', 'match_persona_description'], fallback: () => false },
    matchCharacterDescription: { path: ['extensions', 'match_character_description'], fallback: () => false },
    matchCharacterPersonality: { path: ['extensions', 'match_character_personality'], fallback: () => false },
    matchCharacterDepthPrompt: { path: ['extensions', 'match_character_depth_prompt'], fallback: () => false },
    matchScenario: { path: ['extensions', 'match_scenario'], fallback: () => false },
    matchCreatorNotes: { path: ['extensions', 'match_creator_notes'], fallback: () => false },
    triggers: { path: ['extensions', 'triggers'], fallback: () => [] },
    ignoreBudget: { path: ['extensions', 'ignore_budget'], fallback: () => false },
}));

const isPlainObject = (/** @type {unknown} */ v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * @param {Record<string, any>} card
 * @param {string[]} path
 */
function at(card, path) {
    return path.reduce((/** @type {any} */ o, k) => (isPlainObject(o) ? o[k] : undefined), card);
}

// Entry fields a card's entry has under other names, or gets from others.
const DERIVED = new Set(['uid', 'addMemo', 'extensions']);
const CARD_KEYS = new Set(['id', 'position', 'extensions', ...[...CARD_FIELDS.values()].flatMap(({ path }) => (path.length === 1 ? path : []))]);

/**
 * A card's entry as an entry of a lorebook. Fields neither side knows are kept under their own names.
 * @param {Record<string, any>} card
 * @param {number} index in the card's list
 * @param {number} uid
 * @returns {Record<string, any>}
 */
function cardEntryAsWorld(card, index, uid) {
    /** @type {Record<string, any>} */
    const world = { uid };
    for (const [field, { path, fallback: read }] of CARD_FIELDS) {
        const value = at(card, path) ?? read(card);
        world[field] = field === 'disable' ? !value : value;
    }
    world.displayIndex ??= index;
    world.addMemo = !!card.comment;
    world.extensions = isPlainObject(card.extensions) ? card.extensions : {};
    return { ...Object.fromEntries(Object.entries(card).filter(([key]) => !CARD_KEYS.has(key))), ...world };
}

/**
 * A card's `character_book` as a lorebook. An entry keeps its id as its number unless another has it already or it isn't a
 * whole number.
 * @param {Record<string, any>} book
 * @returns {Record<string, any> & { entries: Record<string, Record<string, any>> }}
 */
export function convertCharacterBook(book) {
    /** @type {Record<string, any>[]} */
    const cards = book.entries;
    const usable = (/** @type {unknown} */ id) => Number.isSafeInteger(id) && Number(id) >= 0;
    let free = 1 + cards.reduce((top, { id }) => (usable(id) ? Math.max(top, id) : top), -1);
    /** @type {Record<string, Record<string, any>>} */
    const entries = {};
    cards.forEach((card, index) => {
        const uid = usable(card.id) && !(card.id in entries) ? card.id : free++;
        entries[uid] = cardEntryAsWorld(card, index, uid);
    });
    return { ...book, entries };
}

/**
 * @param {Record<string, any>} entry
 * @param {string} uid
 * @returns {Record<string, any>}
 */
function worldEntryAsCard(entry, uid) {
    /** @type {Record<string, any>} */
    const card = {
        id: Number(uid),
        use_regex: true,
        ...Object.fromEntries(Object.entries(entry).filter(([key]) => !DERIVED.has(key) && !CARD_FIELDS.has(key))),
        position: Number(entry.position ?? world_info_position.before) === world_info_position.before ? 'before_char' : 'after_char',
        extensions: { ...entry.extensions },
    };
    for (const [field, { path }] of CARD_FIELDS) {
        const value = field === 'disable' ? !entry.disable : entry[field];
        if (value === undefined) continue;
        if (path.length === 1) card[path[0]] = value;
        else card.extensions[path[1]] = value;
    }
    return card;
}

/**
 * A lorebook as a card's `character_book`.
 * @param {Record<string, any>} book
 * @returns {Record<string, any> & { entries: Record<string, any>[] }}
 */
export function cardBookOf({ entries, ...own }) {
    return { ...own, extensions: isPlainObject(own.extensions) ? own.extensions : {}, entries: Object.entries(entries).map(([uid, entry]) => worldEntryAsCard(entry, uid)) };
}
