import { expect, test } from 'vite-plus/test';
import type { LayoutSection } from '../../prompt-layout.ts';
import { movedSection, withoutSection } from '../LayoutEditor.tsx';

const LAYOUT: LayoutSection[] = [
    { id: 'group', parent: 'chat_history', at: { fromEnd: 2 }, order: 50 },
    { id: 'scenario', parent: 'group' },
    { id: 'chat_history' },
];
const ids = (layout: LayoutSection[]) => layout.map((section) => section.id);

test('moves a section before or after another', () => {
    expect(ids(movedSection(LAYOUT, 'chat_history', { before: 'group' }))).toEqual([
        'chat_history',
        'group',
        'scenario',
    ]);
    expect(ids(movedSection(LAYOUT, 'group', { after: 'scenario' }))).toEqual(['scenario', 'group', 'chat_history']);
});

test('what was part of a deleted section goes where that was', () => {
    expect(withoutSection(LAYOUT, 'group')).toEqual([
        { id: 'scenario', parent: 'chat_history', at: { fromEnd: 2 }, order: 50 },
        { id: 'chat_history' },
    ]);
});
