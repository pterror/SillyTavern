import { render } from '@solidjs/web';
import { flush } from 'solid-js';
import { expect, test } from 'vite-plus/test';
import { DialogSurface } from './dialog.tsx';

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
