import { flush } from 'solid-js';
import { expect, test, vi } from 'vite-plus/test';
import { cropGroupAvatar } from './Crop.tsx';
import type { CropRect } from './Crop.tsx';

test('cropping requires a rectangle and disposes its widget after confirmation or cancellation', async () => {
    let changed: ((rect: CropRect) => void) | undefined;
    const dispose = vi.fn();
    const bind = vi.fn((_image: HTMLImageElement, change: (rect: CropRect) => void) => {
        changed = change;
        return dispose;
    });
    const answer = cropGroupAvatar('/image.png', bind, (text) => text);
    flush();
    const dialog = document.querySelector<HTMLDialogElement>('dialog')!;
    const ok = dialog.querySelector<HTMLButtonElement>('.popup-button-ok')!;
    expect(ok.disabled).toBe(true);
    dialog.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(dispose).not.toHaveBeenCalled();
    changed!({ x: 0, y: 0, width: 0, height: 0 });
    flush();
    expect(ok.disabled).toBe(true);
    const rect = { x: 10, y: 15, width: 100, height: 150 };
    changed!(rect);
    flush();
    expect(ok.disabled).toBe(false);
    ok.click();
    expect(await answer).toEqual(rect);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(dialog.isConnected).toBe(false);

    const cancelled = cropGroupAvatar('/other.png', bind, (text) => text);
    flush();
    document.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(await cancelled).toBeNull();
    expect(dispose).toHaveBeenCalledTimes(2);
    expect(document.querySelector('dialog')).toBeNull();
});
