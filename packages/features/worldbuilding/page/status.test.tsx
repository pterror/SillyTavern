import { flush as flushSync } from 'solid-js';
import { render } from '@solidjs/web';
import { expect, test } from 'vite-plus/test';
import { UiProvider, untranslated } from '@st/page/context';
import { testCommands } from '@st/page/focus-actions';
import type { Client } from '@st/page/client';
import type { CardSettings } from '../protocol.ts';
import { WbProvider } from './context.ts';
import type { Wb } from './context.ts';
import { StatusDot, StatusLegend, StatusControl, statusOf } from './Status.tsx';

test('ranks disabled and constant above vector search', () => {
    expect(statusOf({ disable: true, constant: true, vectorized: true })).toBe('never');
    expect(statusOf({ disable: false, constant: true, vectorized: true })).toBe('always');
    expect(statusOf({ disable: false, constant: false, vectorized: true })).toBe('found');
    expect(statusOf({ disable: false, constant: false, vectorized: false })).toBe('keyword');
});

test("names the dot's status and explains all four patterns", () => {
    const host = document.createElement('div');
    const dispose = render(
        () => (
            <UiProvider value={{ client: {} as Client, ...testCommands(), t: untranslated }}>
                <StatusDot status="found" />
                <StatusLegend />
            </UiProvider>
        ),
        host,
    );
    expect(host.querySelector('.wb-status-found')?.getAttribute('aria-label')).toBe(
        'Vectorized: Activated by vector search',
    );
    expect(host.querySelectorAll('.wb-status-legend .wb-status-dot')).toHaveLength(4);
    expect(host.querySelector('.wb-status-legend')?.textContent).toBe('KeywordConstantVectorizedDisabled');
    dispose();
});

test('changes status from the overview dot without opening the card', () => {
    const sent: unknown[] = [];
    const host = document.createElement('div');
    document.body.append(host);
    let cardClicks = 0;
    const wb = {
        edit: async (type: string, payload: unknown) => {
            sent.push({ type, payload });
            return { done: 'saved', text: null };
        },
    } as Wb;
    const cardSettings = { version: '9', status: 'found' } as CardSettings;
    const dispose = render(
        () => (
            <UiProvider value={{ client: {} as Client, ...testCommands(), t: untranslated }}>
                <WbProvider value={wb}>
                    <div onClick={() => cardClicks++}>
                        <StatusControl book="1" entry="2" name="Lamp" cardSettings={cardSettings} />
                    </div>
                </WbProvider>
            </UiProvider>
        ),
        host,
    );
    try {
        const opener = host.querySelector<HTMLButtonElement>('.wb-status-control')!;
        opener.click();
        flushSync();
        expect(opener.getAttribute('aria-expanded')).toBe('true');
        expect(host.querySelectorAll('.wb-status-option')).toHaveLength(4);
        expect(host.querySelector('.wb-status-option[aria-pressed="true"]')?.textContent).toContain('Vectorized');
        host.querySelectorAll<HTMLButtonElement>('.wb-status-option')[1]!.click();
        flushSync();
        expect(sent[0]).toEqual({
            type: 'worldbuilding.setEntrySettings',
            payload: {
                book: '1',
                entry: '2',
                version: '9',
                fields: { disable: false, constant: true, vectorized: false },
            },
        });
        expect(host.querySelector('.wb-status-picker')).toBeNull();
        expect(document.activeElement).toBe(opener);
        opener.click();
        flushSync();
        host.querySelectorAll<HTMLButtonElement>('.wb-status-option')[3]!.click();
        flushSync();
        expect(sent[1]).toEqual({
            type: 'worldbuilding.setEntrySettings',
            payload: { book: '1', entry: '2', version: '9', fields: { disable: true } },
        });
        expect(cardClicks).toBe(0);
    } finally {
        dispose();
        host.remove();
    }
});
