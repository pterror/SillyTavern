import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { expect, test, vi } from 'vite-plus/test';
import { UiProvider } from '@st/page/context';
import type { Ui } from '@st/page/context';
import type { Item } from '../protocol.ts';
import { TextSurface, createTextSurface } from './TextSurface.tsx';

test('a text surface draws synchronously, snapshots matches and disposes its reader on context changes and removal', () => {
    const state = createTextSurface();
    const [item, setItem] = createSignal<Item>({
        id: 'a',
        index: 0,
        name: 'First',
        text: 'Plain',
        role: 'assistant',
        date: null,
        nodeId: null,
        card: null,
        opening: null,
        macros: null,
        written: null,
    });
    const stopped = vi.fn();
    const drawn = vi.fn();
    const reader = vi.fn((host: HTMLElement) => ({
        show(text: string, spans: readonly number[] | null) {
            drawn(text, spans);
            host.textContent = text;
        },
        stop: stopped,
    }));
    const host = document.createElement('div');
    document.body.append(host);
    const ui = { t: (text: string) => text } as unknown as Ui;
    const dispose = render(
        () => (
            <UiProvider value={ui}>
                <TextSurface state={state} item={item()} old={{ reader }} mesId={0} card={null} />
            </UiProvider>
        ),
        host,
    );
    expect(host.textContent).toBe('Plain');
    expect(reader).not.toHaveBeenCalled();
    const spans = [0, 3];
    state.show('Rendered', spans);
    expect(host.textContent).toBe('Rendered');
    expect(drawn).toHaveBeenCalledTimes(1);
    const widget = reader.mock.calls[0]![0];
    const stamp = state.key();
    spans.push(4, 6);
    expect(state.key()).toBe(stamp);
    expect(drawn.mock.calls[0]?.[1]).toEqual([0, 3]);
    state.show('Updated', spans);
    expect(host.textContent).toBe('Updated');
    expect(reader.mock.calls[0]?.[0]).toBe(widget);
    expect(reader).toHaveBeenCalledTimes(1);
    setItem({ ...item(), name: 'Second', macros: { '{{char}}': 'Second' } });
    flush();
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(reader).toHaveBeenCalledTimes(2);
    dispose();
    host.remove();
    expect(stopped).toHaveBeenCalledTimes(2);
    const calls = drawn.mock.calls.length;
    state.show('Late', null);
    expect(drawn).toHaveBeenCalledTimes(calls);
});
