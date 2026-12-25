import { createSignal, flush } from 'solid-js';
import { render } from '@solidjs/web';
import { afterEach, expect, test } from 'vite-plus/test';
import { KitProvider, toElement, viewOf } from '@st/kit/host';
import type { Kit } from '@st/kit/host';
import type { Client } from '@st/page/client';
import { TabProvider } from '@st/page/context';
import { data } from '@st/protocol/test-data';
import type { Counts, StatsView } from '../../protocol.ts';
import { UsageStats, generationTime } from '../UsageStats.tsx';
import { textString } from '@st/protocol/text';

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

const kit: Kit = { translate: () => undefined, locale: 'en', keys: () => undefined, command: () => undefined };

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

// Mounts `UsageStats` with a fake client; `push` sets its view.
function mount() {
    const [view, setView] = createSignal<StatsView | undefined>(undefined);
    const client: Client = {
        send: async () => ({ ok: true }),
        view: <T,>() => view as unknown as () => T | undefined,
        write: () => {},
        flush: async () => true,
        keptView: () => ({ now: () => undefined, before: () => undefined }),
        sessionMoved: async () => {},
        reread: async () => {},
        version: () => 0,
    };
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(
        () => (
            <KitProvider value={kit}>
                <TabProvider
                    value={{
                        id: 'stats',
                        session: () => 'stats',
                        client,
                        active: () => true,
                        openPage: async () => ({ error: 'no tabs' }),
                    }}
                >
                    {toElement(viewOf(UsageStats, {}))}
                </TabProvider>
            </KitProvider>
        ),
        host,
    );
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    return {
        host,
        push: (next: StatsView) => {
            setView(next);
            flush();
        },
    };
}

const facts = (host: HTMLElement) =>
    [...host.querySelectorAll('dt')].map((term) => [term.textContent, term.nextElementSibling?.textContent]);
const heading = (host: HTMLElement) => host.querySelector('h1, h2, h3, h4, h5, h6')?.textContent;

test("shows the user's stats the view names", () => {
    const stand = mount();
    stand.push({ of: null });
    expect(facts(stand.host)).toEqual([]);
    stand.push({ of: 'all', counts, oldStatsFile: data('old.json') });
    expect(heading(stand.host)).toBe('User Stats');
    expect(facts(stand.host)).toEqual([
        ['Chatting Since', 'Never'],
        ['Chat Time', '1 day, 1 hour, 1 minute, 1 second (+2 replies without generation time)'],
        ['User Messages', '4'],
        ['Character Messages', '3'],
        ['User Words', '40'],
        ['Character Words', '90'],
        ['Swipes', '1'],
    ]);
    expect(stand.host.querySelector('[data-kit=note]')?.textContent).toContain('old.json');
});

test("shows a character's stats, since its first chat, without the old stats file", () => {
    const stand = mount();
    stand.push({ of: 'character', character: '7', counts: { ...counts, firstChat: Date.now() - 3 * 86_400_000 } });
    expect(heading(stand.host)).toBe('Character Stats');
    expect(facts(stand.host)[0]).toEqual(['First Interaction', '3 days ago']);
    expect(stand.host.querySelector('time')?.getAttribute('datetime')).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(stand.host.querySelector('[data-kit=note]')).toBeNull();
});

test('names only nonzero units above seconds', () => {
    const shown = (ms: number) => textString(generationTime(ms));
    expect(shown(0)).toBe('0 seconds');
    expect(shown(61_500)).toBe('1 minute, 1 second');
    expect(shown(3_600_000)).toBe('1 hour, 0 seconds');
    expect(shown(183_925_000)).toBe('2 days, 3 hours, 5 minutes, 25 seconds');
});
