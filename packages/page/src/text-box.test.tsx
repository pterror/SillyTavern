import { render } from '@solidjs/web';
import { flush } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { UiProvider } from './context.ts';
import type { Ui } from './context.ts';
import { TextBox, createTextBox } from './text-box.tsx';
import type { TextBoxPorts } from './text-box.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});
function mount() {
    const host = document.createElement('div');
    document.body.append(host);
    const state = createTextBox('initial');
    const readerStop = vi.fn(),
        editorStop = vi.fn(),
        update = vi.fn(),
        paint = vi.fn(),
        changed = vi.fn();
    let edit: ((text: string) => void) | undefined;
    let done: (() => void) | undefined;
    const old: TextBoxPorts = {
        changed,
        image: () => false,
        editAt: () => 0,
        reader: vi.fn(() => ({ show: paint, stop: readerStop })),
        editor: vi.fn((_host, _text, _at, onChange, onDone) => {
            edit = onChange;
            done = onDone;
            return { update, stop: editorStop };
        }),
    };
    const ui = { t: (text: string) => text } as unknown as Ui;
    const dispose = render(
        () => (
            <UiProvider value={ui}>
                <TextBox state={state} placeholder="Empty" old={old} />
            </UiProvider>
        ),
        host,
    );
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    flush();
    const click = (selector: string) => {
        host.querySelector<HTMLButtonElement>(selector)!.click();
        flush();
    };
    return {
        state,
        host,
        old,
        readerStop,
        editorStop,
        update,
        paint,
        changed,
        click,
        dispose,
        edit: (text: string) => {
            edit!(text);
        },
        done: () => {
            done!();
            flush();
        },
    };
}
test('external writes update a live editor, and cancel restores its original value once', () => {
    const s = mount();
    s.state.show('before editing');
    expect(s.old.reader).toHaveBeenCalledTimes(1);
    s.click('.fa-pencil');
    expect(s.readerStop).toHaveBeenCalledTimes(1);
    s.edit('typed');
    expect(s.state.read()).toBe('typed');
    expect(s.changed).toHaveBeenCalledExactlyOnceWith('typed');
    s.state.show('outside write');
    expect(s.update).toHaveBeenLastCalledWith('outside write');
    expect(s.old.editor).toHaveBeenCalledTimes(1);
    s.changed.mockClear();
    s.click('.fa-xmark');
    expect(s.editorStop).toHaveBeenCalledTimes(1);
    expect(s.state.read()).toBe('before editing');
    expect(s.changed).toHaveBeenCalledExactlyOnceWith('before editing');
    expect(s.paint).toHaveBeenLastCalledWith('before editing');
});
test('confirm keeps edits; disposal detaches the editor from future writes', () => {
    const s = mount();
    s.click('.fa-pencil');
    s.edit('kept');
    s.done();
    expect(s.state.read()).toBe('kept');
    expect(s.editorStop).toHaveBeenCalledTimes(1);
    s.click('.fa-pencil');
    s.dispose();
    expect(s.editorStop).toHaveBeenCalledTimes(2);
    s.update.mockClear();
    s.state.show('later');
    expect(s.update).not.toHaveBeenCalled();
});
