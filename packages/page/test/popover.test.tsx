import { Show, createSignal, flush } from 'solid-js';
import { render } from '@solidjs/web';
import { expect, test, vi } from 'vite-plus/test';
import { UiProvider, untranslated } from '../src/context.ts';
import type { Ui } from '../src/context.ts';
import { createWindow } from '../src/client.ts';
import { testCommands } from '../src/focus-actions.ts';
import { float } from '../src/layers/popover.ts';
import { Autocomplete } from '../src/autocomplete.tsx';

test.each([false, true])('opens a floating element only while connected (connected: %s)', (connected) => {
    const host = document.createElement('div');
    document.body.append(host);
    const detached = document.createElement('div');
    const show = vi.spyOn(detached, 'showPopover');
    const Probe = () => {
        float(() => detached, { anchor: () => undefined, close: () => {} });
        return connected ? detached : null;
    };
    const ui: Ui = {
        ...testCommands(),
        client: createWindow({ act: async () => ({ ok: true, at: null }), home: () => 'session' }).home,
        t: untranslated,
    };
    const dispose = render(
        () => (
            <UiProvider value={ui}>
                <Probe />
            </UiProvider>
        ),
        host,
    );
    try {
        expect(show).toHaveBeenCalledTimes(connected ? 1 : 0);
    } finally {
        dispose();
        host.remove();
    }
});

test("consumes Escape when close returns a setter's false value", () => {
    const host = document.createElement('div');
    document.body.append(host);
    const [open, setOpen] = createSignal(true);
    let anchor: HTMLInputElement | undefined;
    const Probe = () => {
        let el: HTMLDivElement | undefined;
        float(() => el, { anchor: () => anchor, close: () => setOpen(false) });
        return (
            <div
                ref={(element) => {
                    el = element;
                }}
            >
                Suggestions
            </div>
        );
    };
    const ui: Ui = {
        ...testCommands(),
        client: createWindow({ act: async () => ({ ok: true, at: null }), home: () => 'session' }).home,
        t: untranslated,
    };
    const closeParent = vi.fn();
    const unregister = ui.commands.register([
        {
            id: 'parent.close',
            label: 'Close parent',
            category: 'Panels',
            keys: ['Escape'],
            typing: true,
            run: closeParent,
        },
    ]);
    const dispose = render(
        () => (
            <UiProvider value={ui}>
                <input
                    ref={(element) => {
                        anchor = element;
                    }}
                />
                <Show when={open()}>
                    <Probe />
                </Show>
            </UiProvider>
        ),
        host,
    );
    try {
        anchor!.focus();
        const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        anchor!.dispatchEvent(event);
        flush();
        expect(open()).toBe(false);
        expect(event.defaultPrevented).toBe(true);
        expect(closeParent).not.toHaveBeenCalled();
    } finally {
        dispose();
        unregister();
        host.remove();
    }
});

test('tells the page a suggestion list closed, while it is still in the page, when the list goes', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const [open, setOpen] = createSignal(false);
    const closed: boolean[] = [];
    const heard = (event: Event) => {
        const target = event.target as HTMLElement;
        if (
            (event as Event & { newState?: string }).newState === 'closed' &&
            target.classList.contains('st-autocomplete-menu')
        ) {
            closed.push(target.isConnected);
        }
    };
    document.addEventListener('beforetoggle', heard, true);
    const ui: Ui = {
        ...testCommands(),
        client: createWindow({ act: async () => ({ ok: true, at: null }), home: () => 'session' }).home,
        t: untranslated,
    };
    const dispose = render(
        () => (
            <UiProvider value={ui}>
                <Autocomplete
                    id="probe"
                    label="Probe"
                    placeholder=""
                    value=""
                    options={[{ value: 'alpha', label: 'alpha' }]}
                    open={open()}
                    status=""
                    onInput={() => {}}
                    onOpen={setOpen}
                    onChoose={() => {}}
                />
            </UiProvider>
        ),
        host,
    );
    try {
        setOpen(true);
        flush();
        expect(document.querySelector('.st-autocomplete-menu')?.matches(':popover-open')).toBe(true);
        setOpen(false);
        flush();
        expect(document.querySelector('.st-autocomplete-menu')).toBeNull();
        expect(closed).toEqual([true]);
    } finally {
        document.removeEventListener('beforetoggle', heard, true);
        dispose();
        host.remove();
    }
});
