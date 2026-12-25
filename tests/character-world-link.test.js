import { describe, test, expect } from 'bun:test';

import { character_world_link, resolveCharacterWorldLink } from '../public/scripts/character-world-link.js';

function card(link, book) {
    const data = { extensions: { world: link } };
    if (book !== undefined) {
        data.character_book = book;
    }
    return { data };
}

function embeddedBook(bookName, content = 'Embedded content') {
    return {
        name: bookName,
        entries: [{ id: 0, keys: ['lighthouse'], content, insertion_order: 1, enabled: true }],
    };
}

describe('resolveCharacterWorldLink', () => {
    const exists = (...names) => (name) => names.includes(name);

    test('returns NONE without a link', () => {
        expect(resolveCharacterWorldLink(card('', embeddedBook('Any')), exists())).toBe(character_world_link.NONE);
        expect(resolveCharacterWorldLink({ data: {} }, exists())).toBe(character_world_link.NONE);
        expect(resolveCharacterWorldLink(null, exists())).toBe(character_world_link.NONE);
        expect(resolveCharacterWorldLink(undefined, exists())).toBe(character_world_link.NONE);
    });

    test('returns FILE for a World file under the linked name', () => {
        expect(resolveCharacterWorldLink(card('Book', embeddedBook('Book')), exists('Book'))).toBe(character_world_link.FILE);
        expect(resolveCharacterWorldLink(card('Book'), exists('Book'))).toBe(character_world_link.FILE);
    });

    test('returns EMBEDDED for an embedded book without a file', () => {
        expect(resolveCharacterWorldLink(card('Book', embeddedBook('Book')), exists())).toBe(character_world_link.EMBEDDED);
        expect(resolveCharacterWorldLink(card('Book', embeddedBook('Something Else')), exists())).toBe(character_world_link.EMBEDDED);
        expect(resolveCharacterWorldLink(card('Book', { entries: [] }), exists())).toBe(character_world_link.EMBEDDED);
    });

    test('returns MISSING without a file or embedded book', () => {
        expect(resolveCharacterWorldLink(card('Book'), exists('Other'))).toBe(character_world_link.MISSING);
    });

    test('looks up only the linked name', () => {
        const lookedUpNames = [];
        resolveCharacterWorldLink(card('Book', embeddedBook('Inner Name')), (name) => {
            lookedUpNames.push(name);
            return false;
        });
        expect(lookedUpNames).toEqual(['Book']);
    });
});
