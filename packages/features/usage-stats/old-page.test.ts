import { expect, test } from 'vite-plus/test';
import { listenToButtons } from './old-page.ts';
import type { StatsOf } from './protocol.ts';

function buttons(rejected: string | null = null) {
    const character = new EventTarget();
    const shown: StatsOf[] = [];
    const failed: string[] = [];
    let currentCharacter: string | null = 'rex.png';
    const stop = listenToButtons(
        { character },
        { currentCharacter: () => currentCharacter, failed: (message) => failed.push(message) },
        async (of) => {
            shown.push(of);
            return rejected;
        },
        (text) => text,
    );
    const click = () => character.dispatchEvent(new Event('click'));
    return { click, shown, failed, stop, noCharacter: () => (currentCharacter = null) };
}

const settle = async () => {
    for (let i = 0; i < 4; i++) await Promise.resolve();
};

test('shows the stats of the character the panel shows', async () => {
    const stand = buttons();
    stand.click();
    stand.noCharacter();
    stand.click();
    await settle();
    expect(stand.shown).toEqual([{ of: 'character', avatar: 'rex.png' }]);
    expect(stand.failed).toEqual([]);
    stand.stop();
    stand.click();
    expect(stand.shown).toHaveLength(1);
});

test('tells the old page when the stats could not be shown', async () => {
    const stand = buttons('internal');
    stand.click();
    await settle();
    expect(stand.failed).toEqual(['Couldn’t load stats. Reload the page.']);
});
