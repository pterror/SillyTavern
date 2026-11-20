import { expect, test, vi } from 'vite-plus/test';
import { testCommands } from './focus-actions.ts';

test('focus actions stop at a native modal while actions inside it still work', () => {
    const { focusActions } = testCommands();
    const layer = document.createElement('div');
    const dialog = document.createElement('dialog');
    const button = document.createElement('button');
    layer.append(dialog);
    dialog.append(button);
    document.body.append(layer);
    const behind = vi.fn(),
        inside = vi.fn();
    const detach = focusActions.attach(layer, { cancel: behind });
    let detachInside = () => {};
    try {
        dialog.showModal();
        button.focus();
        expect(focusActions.of('cancel')).toBeUndefined();
        detachInside = focusActions.attach(button, { cancel: inside });
        focusActions.of('cancel')?.(new Event('keydown'));
        expect(inside).toHaveBeenCalledTimes(1);
        expect(behind).not.toHaveBeenCalled();
    } finally {
        detachInside();
        detach();
        dialog.close();
        layer.remove();
    }
});
