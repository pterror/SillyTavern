import { expect, test } from 'vite-plus/test';
import { find, soughtOf } from '../src/palette-match.ts';

const list = [
    { id: 'world', label: 'Add World', aliases: ['Lorebook', 'World Info'] },
    { id: 'lore', label: 'Import a lorebook' },
    { id: 'again', label: 'Regenerate', aliases: ['/regen', 'Reroll'] },
    { id: 'start', label: 'Start Over', aliases: ['New Chat', '/newchat'] },
].map(soughtOf);

test('finds by label before by alias, and names the alias', () => {
    const found = find(list, 'LORE');
    expect(found.ids).toEqual(['lore', 'world']);
    expect([...found.by]).toEqual([['world', 'Lorebook']]);
});

test('finds by words spread over the label and an alias', () => {
    const found = find(list, 'add lorebook');
    expect(found.ids).toEqual(['world']);
    expect(found.by.get('world')).toBe('Lorebook');
    expect(find(list, 'add reroll').ids).toEqual([]);
});

test('names no alias for what its label finds', () => {
    const found = find(list, 'world');
    expect(found.ids).toEqual(['world']);
    expect(found.by.size).toBe(0);
});

test('finds a slash command with or without its slash', () => {
    expect(find(list, '/regen').by.get('again')).toBe('/regen');
    expect(find(list, 'regen').ids).toEqual(['again']);
    expect(find(list, 'chat').by.get('start')).toBe('New Chat');
});
