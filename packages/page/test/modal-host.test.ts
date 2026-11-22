import { afterEach, expect, test } from 'vite-plus/test';
import { hostPopoversInModals } from '../src/layers/popover.ts';

const stops: (() => void)[] = [];
afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    document.body.replaceChildren();
});

function page() {
    stops.push(hostPopoversInModals(document));
    const home = document.createElement('div');
    const before = document.createElement('span');
    const popover = document.createElement('div');
    popover.popover = 'manual';
    const after = document.createElement('span');
    home.append(before, popover, after);
    document.body.append(home);
    return { home, popover };
}

function modal() {
    const dialog = document.createElement('dialog');
    document.body.append(dialog);
    dialog.showModal();
    return dialog;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test('leaves a popover in place when no modal is open', () => {
    const { home, popover } = page();
    popover.showPopover();
    expect(popover.parentNode).toBe(home);
});

test('moves a popover into the open modal until it hides', () => {
    const { home, popover } = page();
    const dialog = modal();
    popover.showPopover();
    expect(popover.parentNode).toBe(dialog);
    expect(popover.matches(':popover-open')).toBe(true);
    popover.hidePopover();
    expect(popover.parentNode).toBe(home);
    expect([...home.children].indexOf(popover)).toBe(1);
});

test('moves a popover into the topmost modal', () => {
    const { popover } = page();
    modal();
    const top = modal();
    popover.showPopover();
    expect(popover.parentNode).toBe(top);
    const own = document.createElement('div');
    own.popover = 'manual';
    top.append(own);
    own.showPopover();
    expect(own.parentNode).toBe(top);
});

test('restores the popover when its modal closes or is removed', async () => {
    const { home, popover } = page();
    const dialog = modal();
    popover.showPopover();
    dialog.close();
    dialog.dispatchEvent(new Event('close'));
    expect(popover.parentNode).toBe(home);
    expect(popover.matches(':popover-open')).toBe(true);

    const gone = modal();
    popover.hidePopover();
    popover.showPopover();
    expect(popover.parentNode).toBe(gone);
    gone.remove();
    await flush();
    expect(popover.parentNode).toBe(home);
    expect(popover.matches(':popover-open')).toBe(true);
});

test('does not restore a popover its owner removed', async () => {
    const { home, popover } = page();
    const dialog = modal();
    popover.showPopover();
    popover.remove();
    await flush();
    dialog.close();
    dialog.dispatchEvent(new Event('close'));
    expect(popover.isConnected).toBe(false);
    expect(home.contains(popover)).toBe(false);
});
