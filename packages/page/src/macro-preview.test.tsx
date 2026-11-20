import { render } from '@solidjs/web';
import { flush } from 'solid-js';
import { expect, test, vi } from 'vite-plus/test';
import { UiProvider } from './context.ts';
import type { Ui } from './context.ts';
import { MacroPreview } from './macro-preview.tsx';

test('a failed preview can retry the captured text and safely display the answer', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const load = vi
        .fn<(text: string) => Promise<string>>()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce('<img>Answer');
    const ui = { t: (text: string) => text } as unknown as Ui;
    const dispose = render(
        () => (
            <UiProvider value={ui}>
                <MacroPreview text="Captured" load={load} close={() => {}} />
            </UiProvider>
        ),
        host,
    );
    try {
        flush();
        await Promise.resolve();
        flush();
        expect(host.querySelector('[role=alert]')).not.toBeNull();
        [...host.querySelectorAll<HTMLButtonElement>('button')]
            .find((button) => button.textContent === 'Retry')!
            .click();
        await Promise.resolve();
        flush();
        expect(load).toHaveBeenNthCalledWith(2, 'Captured');
        expect(host.querySelector('pre')?.textContent).toBe('<img>Answer');
        expect(host.querySelector('img')).toBeNull();
    } finally {
        dispose();
        host.remove();
    }
});
