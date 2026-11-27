import { render } from '@solidjs/web';
import { flush } from 'solid-js';
import { expect, test, vi } from 'vite-plus/test';
import { DialogSurface, ask } from './dialog.tsx';
import type { TextBoxPorts } from '../text-box.tsx';

test('restores focus to the trigger when a nested dialog is disposed', () => {
    const trigger = document.createElement('button');
    const host = document.createElement('div');
    document.body.append(trigger, host);
    trigger.focus();
    const dispose = render(
        () => (
            <DialogSurface title="Preview" onAnswer={() => {}}>
                Preview
            </DialogSurface>
        ),
        host,
    );
    try {
        flush();
        const dialog = host.querySelector('dialog')!;
        dialog.querySelector<HTMLButtonElement>('button')!.focus();
        dispose();
        expect(document.activeElement).toBe(trigger);
        expect(host.querySelector('dialog')).toBeNull();
    } finally {
        dispose();
        trigger.remove();
        host.remove();
    }
});

test('counts the text an editor writes in it as a draft, as it is typed', () => {
    const shown = vi.fn();
    let typed: ((text: string) => void) | undefined;
    const editor: TextBoxPorts = {
        changed() {},
        editAt: () => 0,
        image: () => false,
        reader: () => ({ show() {}, stop() {} }),
        editor: (_host, _text, _at, change) => {
            typed = change;
            return { update() {}, stop() {} };
        },
        count: vi.fn(() => ({ show: shown, stop() {} })),
    };
    void ask({ kind: 'input', message: 'Edit merged', value: 'Merged text.', editor }, (text) => text);
    flush();
    try {
        expect(editor.count).toHaveBeenCalledExactlyOnceWith(expect.any(HTMLElement), { draft: true });
        expect(shown).toHaveBeenLastCalledWith('Merged text.', undefined);
        typed!('Merged text, edited.');
        flush();
        expect(shown).toHaveBeenLastCalledWith('Merged text, edited.', undefined);
    } finally {
        document.querySelector('dialog')?.closest('div')?.remove();
    }
});
