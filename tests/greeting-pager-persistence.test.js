import { describe, test, expect, jest } from '@jest/globals';
import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from 'espree';
import { pagerSelection, selectedGreetingIndex } from '../public/scripts/greeting-pager-selection.js';

const source = fs.readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');
const names = new Set(['applyGreetingOpSuccess', 'endGreetingPagerEdit', 'dropUncommittedPagerSlot', 'setGreetingPagerGreetings', 'keepSelectedGreeting', 'navigateGreetingPager']);
const functions = parse(source, { ecmaVersion: 'latest', sourceType: 'module', range: true }).body
    .filter(node => node.type === 'FunctionDeclaration' && names.has(node.id.name))
    .map(node => source.slice(...node.range)).join('\n');

function pager() {
    const context = vm.createContext({
        greetingPagerState: { owner: 'a.png', index: 2, greetings: ['First', 'Second', 'New'], ids: [0, 1, undefined], hashes: [10, 20], defaults: [true, false, false], committed: [true, true, false] },
        greetingPagerEdit: null,
        selectedGreetings: new Map([['a.png', { id: 1 }]]),
        menu_type: 'character_edit',
        renderGreetingPager: jest.fn(), clearSameGreeting: jest.fn(),
        pagerSelection, selectedGreetingIndex,
        nextGreetingSelectionOrder: () => 1,
        getRequestHeaders: () => ({}),
        fetch: jest.fn().mockResolvedValue({ ok: true }),
        $: () => ({ val: () => '' }),
        greetingSaveRuns: new Map([['a.png', {}]]),
        applyGreetingsModelToCharacter: jest.fn(),
        takeFirstMessageSwipes: jest.fn().mockResolvedValue(undefined),
        firstMessageOwnerOf: () => null,
        refreshFirstMessageActions: jest.fn(),
        chatElement: { children: () => null },
    });
    vm.runInContext(functions, context);
    return context;
}

describe('greeting pager persistence', () => {
    test('remembers the assigned id of a confirmed new greeting', () => {
        const p = pager();
        p.greetingPagerEdit = { position: 2, id: 7, committed: true, pending: { owner: 'a.png', card: { greetings: ['First', 'Second', 'New'], ids: [0, 1, 7], hashes: [10, 20, 70], defaultIndex: 0 } } };
        p.endGreetingPagerEdit();
        expect(p.greetingPagerState.index).toBe(2);
        expect(JSON.parse(p.fetch.mock.calls[0][1].body)).toMatchObject({ avatar_url: 'a.png', greeting_id: 7, expected_hash: 70 });
        expect(p.selectedGreetings.get('a.png')).toEqual({ id: 7 });
    });

    test('remembers the greeting a cancelled empty slot returns to', () => {
        const p = pager();
        p.selectedGreetings.set('a.png', { id: 0 });
        p.greetingPagerEdit = { position: 2, committed: false, pending: null };
        p.endGreetingPagerEdit();
        expect(p.greetingPagerState.index).toBe(1);
        expect(JSON.parse(p.fetch.mock.calls[0][1].body).greeting_id).toBe(1);
    });

    test('skips sending an unsaved slot or an unchanged selection', () => {
        const p = pager();
        p.keepSelectedGreeting();
        expect(p.fetch).not.toHaveBeenCalled();
        p.greetingPagerState.index = 0;
        p.keepSelectedGreeting();
        p.keepSelectedGreeting();
        expect(p.fetch).toHaveBeenCalledTimes(1);
    });

    test('remembers the replacement after deleting the current greeting', async () => {
        const p = pager();
        p.greetingPagerState.ids[2] = 7;
        p.selectedGreetings.set('a.png', { id: 7 });
        await p.applyGreetingOpSuccess({ avatar: 'a.png' }, { greetings: ['First', 'Second'], ids: [0, 1], hashes: [10, 20], defaultPosition: 0 });
        expect(p.greetingPagerState.index).toBe(1);
        expect(JSON.parse(p.fetch.mock.calls[0][1].body).greeting_id).toBe(1);
    });
});
