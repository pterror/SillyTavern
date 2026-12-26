/* global BigInt */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { emptyUser } from './converted-user.fixture.js';

/** @type {Awaited<ReturnType<typeof emptyUser>>} */
let user;

const MISSING = Symbol('missing');

const FAV_CASES = [
    ['true', true, true],
    ['false', false, false],
    ['"true"', 'true', true],
    ['"false"', 'false', false],
    ['1', 1, true],
    ['0', 0, false],
    ['null', null, false],
    ['missing', MISSING, false],
    ['"yes"', 'yes', false],
];

beforeEach(async () => {
    user = await emptyUser('st-fav-normalize-characters-test-');
});

afterEach(() => user.close());

/**
 * @param {string} id
 * @returns {Promise<{ fav: number, shallow: any, card: any }>}
 */
async function readCharacterRow(id) {
    const { lib } = user.store;
    const character = BigInt(id);
    const [row] = await lib.rows([character]);
    const [card] = await lib.cards([character]);
    return { fav: (await lib.character(character))?.fav ? 1 : 0, shallow: row?.item, card };
}

/** @param {string} id */
async function storedFav(id) {
    const row = await readCharacterRow(id);
    return { fav: row.fav, shallowFav: row.shallow.fav, shallowExtensionsFav: row.shallow.data.extensions.fav };
}

/**
 * @param {boolean} expected
 * @returns {Awaited<ReturnType<typeof storedFav>>}
 */
function storedFavFor(expected) {
    return { fav: expected ? 1 : 0, shallowFav: expected, shallowExtensionsFav: expected };
}

/** @param {object} overrides */
function cardJson(overrides = {}) {
    return JSON.stringify({
        name: 'Bob',
        create_date: '2024-01-01T00:00:00.000Z',
        data: { name: 'Bob', tags: [], creator: '', character_version: '', creator_notes: '', extensions: { world: '' } },
        ...overrides,
    });
}

/** @param {unknown} value */
function cardWithFav(value) {
    const card = JSON.parse(cardJson());
    if (value !== MISSING) {
        card.fav = value;
        card.data.extensions.fav = value;
    }
    return JSON.stringify(card);
}

/**
 * @param {unknown} value
 * @returns {Promise<string>}
 */
async function writeBob(value) {
    return String((await user.store.lib.writeCard({ avatar: 'Bob.png' }, cardWithFav(value))).id);
}

describe('character fav writers', () => {
    test.each(FAV_CASES)('writeCard, new row: %s', async (_label, value, expected) => {
        const id = await writeBob(value);
        expect(await storedFav(id)).toEqual(storedFavFor(expected));
    });

    test.each([[true, 'false'], [false, 'true']])('writeCard keeps an existing row\'s column (%p) over the card (%p)', async (existing, cardValue) => {
        const id = await writeBob(existing);
        await user.store.lib.writeCard(BigInt(id), cardWithFav(cardValue));
        expect(await storedFav(id)).toEqual(storedFavFor(existing));
    });
});

describe('characters sent', () => {
    test.each(FAV_CASES)('have both fav fields as the column boolean for %s', async (_label, value, expected) => {
        const id = await writeBob(value);

        /** @type {[string, any][]} */
        const sent = [];

        for (const filter of [{}, { search: 'bob' }]) {
            const { rows } = await user.store.lib.query({ ...filter, limit: 10 });
            sent.push([`row ${JSON.stringify(filter)}`, rows.find(r => r.id === id)?.item]);
        }

        expect(sent.map(([route, record]) => [route, record?.fav, record?.data?.extensions?.fav]))
            .toEqual(sent.map(([route]) => [route, expected, expected]));
    }, 30000);
});
