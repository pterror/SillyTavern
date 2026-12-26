import { createRoot, createSignal, flush } from 'solid-js';
import { expect, test, vi } from 'vite-plus/test';
import { text } from '@st/protocol/text';
import { heldEdit } from './held-edit.ts';

const by = { byKey: true };

function open(save: (next: string) => Promise<void>) {
    const [stored, setStored] = createSignal('old');
    const failed = vi.fn();
    const held = createRoot(() => heldEdit({ stored, save, failed }));
    const type = (next: string) => {
        held.edit.begin();
        held.type(next);
        flush();
    };
    return { held, setStored, failed, type };
}

test('done twice while it is being saved is one save', async () => {
    const save = vi.fn(async () => {});
    const { held, type } = open(save);
    type('new');
    await Promise.all([held.edit.done(by), held.edit.done(by)]);
    flush();
    expect(save.mock.calls).toEqual([['new']]);
    expect(held.edit.isOpen()).toBe(false);
});

test('a text that was not saved stays, and can be saved again', async () => {
    const save = vi.fn(async (_next: string) => {});
    save.mockRejectedValueOnce(text`No.`);
    const { held, failed, type } = open(save);
    type('new');
    held.edit.left(Promise.resolve());
    await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
    flush();
    expect([held.value(), held.edit.isOpen()]).toEqual(['new', true]);
    await held.edit.done(by);
    flush();
    expect([save.mock.calls.length, held.edit.isOpen()]).toEqual([2, false]);
});

test('canceling shows what is stored by then, and restoring what was typed', () => {
    const { held, setStored, type } = open(async () => {});
    type('new');
    setStored('from elsewhere');
    void held.edit.cancel(by);
    flush();
    expect([held.value(), held.canRestore()]).toEqual(['from elsewhere', true]);
    held.restore();
    flush();
    expect([held.value(), held.edit.isOpen(), held.canRestore()]).toEqual(['new', true, false]);
});
