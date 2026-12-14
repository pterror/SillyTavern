import { flush as flushSync } from 'solid-js';
import { createRoot, createSignal } from 'solid-js';
import { render } from '@solidjs/web';
import { expect, test } from 'vite-plus/test';
import type { Client } from '@st/page/client';
import { TabProvider, UiProvider } from '@st/page/context';
import { testCommands } from '@st/page/focus-actions';
import type { Counts, StatsOf, StatsView } from '../protocol.ts';
import { UsageStats, generationTime, listenToButtons } from './UsageStats.tsx';

const counts: Counts = {
    firstChat: null,
    generationMs: 90_061_000,
    repliesWithoutTime: 2,
    userMessages: 4,
    characterMessages: 3,
    userWords: 40,
    characterWords: 90,
    swipes: 1,
};

// The stats drawn in their tab, whose session's view is `push`ed.
function mount() {
    const [view, setView] = createSignal<StatsView | undefined>(undefined);
    const client: Client = {
        send: async () => ({ ok: true }),
        view: <T,>() => view as unknown as () => T | undefined,
        write: () => {},
        flush: async () => true,
        sessionMoved: async () => {},
        reread: async () => {},
        version: () => 0,
    };
    const host = document.createElement('div');
    document.body.append(host);
    createRoot(() =>
        render(
            () => (
                <UiProvider value={{ client, ...testCommands(), t: (text) => text }}>
                    <TabProvider
                        value={{
                            id: 'stats',
                            session: () => 'stats',
                            client,
                            active: () => true,
                            openPage: async () => ({ error: 'no tabs' }),
                        }}
                    >
                        <UsageStats />
                    </TabProvider>
                </UiProvider>
            ),
            host,
        ),
    );
    return {
        host,
        push: (next: StatsView) => {
            setView(next);
            flushSync();
        },
    };
}

const rows = (host: HTMLElement) =>
    [...host.querySelectorAll('.rm_stat_block')].map((row) => [
        row.querySelector('.rm_stat_name')?.textContent,
        row.querySelector('.rm_stat_value')?.textContent,
    ]);

test("shows the user's stats the view names", () => {
    const stand = mount();
    stand.push({ of: null });
    expect(rows(stand.host)).toEqual([]);
    stand.push({ of: 'all', counts, oldStatsFile: 'old.json' });
    expect(stand.host.querySelector('h3')?.textContent).toBe('User Stats');
    expect(rows(stand.host)).toEqual([
        ['Chatting Since:', 'Never'],
        ['Chat Time:', '1 day, 1 hour, 1 minute, 1 second (+2 replies without generation time)'],
        ['User Messages:', '4'],
        ['Character Messages:', '3'],
        ['User Words:', '40'],
        ['Character Words:', '90'],
        ['Swipes:', '1'],
    ]);
    expect(stand.host.querySelector('small')?.textContent).toContain('old.json');
});

test("shows a character's stats without the old stats file", () => {
    const stand = mount();
    stand.push({ of: 'character', avatar: 'rex.png', counts });
    expect(stand.host.querySelector('h3')?.textContent).toBe('Character Stats');
    expect(rows(stand.host)[0]).toEqual(['First Interaction:', 'Never']);
    expect(stand.host.querySelector('small')).toBeNull();
});

function buttons(rejected: string | null = null) {
    const all = document.createElement('div');
    const character = document.createElement('i');
    const shown: StatsOf[] = [];
    const failed: string[] = [];
    let currentCharacter: string | null = 'rex.png';
    const stop = listenToButtons(
        { all, character },
        { currentCharacter: () => currentCharacter, failed: (message) => failed.push(message) },
        async (of) => {
            shown.push(of);
            return rejected;
        },
        (text) => text,
    );
    return { all, character, shown, failed, stop, noCharacter: () => (currentCharacter = null) };
}

const settle = async () => {
    for (let i = 0; i < 4; i++) await Promise.resolve();
};

test("shows the user's stats, and the stats of the character the panel shows", async () => {
    const stand = buttons();
    stand.all.click();
    stand.character.click();
    stand.noCharacter();
    stand.character.click();
    await settle();
    expect(stand.shown).toEqual([{ of: 'all' }, { of: 'character', avatar: 'rex.png' }]);
    expect(stand.failed).toEqual([]);
    stand.stop();
    stand.all.click();
    expect(stand.shown).toHaveLength(2);
});

test('tells the old page when the stats could not be shown', async () => {
    const stand = buttons('internal');
    stand.all.click();
    await settle();
    expect(stand.failed).toEqual(['Couldn’t load stats. Reload the page.']);
});

test('names only nonzero units above seconds', () => {
    const same = (text: string) => text;
    expect(generationTime(0, same)).toBe('0 seconds');
    expect(generationTime(61_500, same)).toBe('1 minute, 1 second');
    expect(generationTime(3_600_000, same)).toBe('1 hour, 0 seconds');
    expect(generationTime(183_925_000, same)).toBe('2 days, 3 hours, 5 minutes, 25 seconds');
});
