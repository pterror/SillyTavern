import { render } from '@solidjs/web';
import { flush } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { UiProvider } from './context.ts';
import type { Ui } from './context.ts';
import { createTextBox } from './text-box.tsx';
import { ExpandedText } from './expanded-text.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});
function mount(preview: (text: string) => Promise<string>) {
    const host = document.createElement('div');
    document.body.append(host);
    const state = createTextBox('Original');
    const stop = vi.fn(),
        update = vi.fn(),
        changed = vi.fn(),
        close = vi.fn();
    const ui = { t: (text: string) => text } as unknown as Ui;
    const dispose = render(
        () => (
            <UiProvider value={ui}>
                <ExpandedText
                    state={state}
                    old={{ changed, editor: () => ({ stop, update }), count: () => ({ show() {}, stop() {} }) }}
                    close={close}
                    preview={preview}
                />
            </UiProvider>
        ),
        host,
    );
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    flush();
    return { host, state, dispose, stop, update };
}
test('renders macro previews of current data safely', async () => {
    const preview = vi.fn(async (text: string) => `<img src=x>${text}`);
    const s = mount(preview);
    s.state.show('Current');
    s.host.querySelector<HTMLButtonElement>('.expanded_macro_preview')!.click();
    flush();
    await Promise.resolve();
    flush();
    expect(preview).toHaveBeenCalledExactlyOnceWith('Current');
    expect(s.host.querySelector('pre')?.textContent).toBe('<img src=x>Current');
    expect(s.host.querySelector('img')).toBeNull();
    s.host.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
    flush();
    expect(s.host.querySelector('dialog')).toBeNull();
    expect(s.stop).not.toHaveBeenCalled();
});
test('disposes the editor and ignores a late preview on close', async () => {
    let respond: (text: string) => void = () => {};
    const s = mount(
        () =>
            new Promise((resolve) => {
                respond = resolve;
            }),
    );
    s.host.querySelector<HTMLButtonElement>('.expanded_macro_preview')!.click();
    flush();
    s.dispose();
    expect(s.stop).toHaveBeenCalledTimes(1);
    s.update.mockClear();
    s.state.show('Later');
    expect(s.update).not.toHaveBeenCalled();
    respond('Late preview');
    await Promise.resolve();
    flush();
    expect(s.host.querySelector('dialog')).toBeNull();
});
