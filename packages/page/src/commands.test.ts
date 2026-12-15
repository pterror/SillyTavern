import { expect, test } from 'vite-plus/test';
import { createCommands } from './commands.ts';

test('a menu lists the commands placed in it that apply now, by group and order, marking where each group starts', () => {
    const commands = createCommands();
    const run = () => undefined;
    const place = (group: string, order: number) => [{ menu: 'main', group, order }];
    let applies = true;
    commands.register([
        { id: 'c', label: 'C', category: 'X', run, menus: place('2-chat', 2) },
        { id: 'a', label: 'A', category: 'X', run, menus: place('1-panels', 1) },
        { id: 'b', label: 'B', category: 'X', run, menus: place('2-chat', 1) },
        { id: 'gone', label: 'Gone', category: 'X', run, menus: place('1-panels', 2), when: () => applies },
        { id: 'other', label: 'Other', category: 'X', run, menus: [{ menu: 'tab', group: '1', order: 1 }] },
        { id: 'none', label: 'None', category: 'X', run },
    ]);
    const listed = () => commands.placedIn('main').map(({ command, startsGroup }) => [command.id, startsGroup]);
    expect(listed()).toEqual([
        ['a', false],
        ['gone', false],
        ['b', true],
        ['c', false],
    ]);
    applies = false;
    expect(listed()).toEqual([
        ['a', false],
        ['b', true],
        ['c', false],
    ]);
});
