import { render } from '@solidjs/web';
import { flush } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { UiProvider } from '@st/page/context';
import type { Ui } from '@st/page/context';
import type { TagChip } from '@st/page/tags';
import { ImportTags } from './Import.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});
const chip = (id: string): TagChip => ({
    id,
    name: id,
    thing: undefined,
    className: '',
    title: '',
    icon: '',
    removable: true,
    inactive: false,
    actionable: false,
});
function mount() {
    const host = document.createElement('div');
    document.body.append(host);
    const answer = vi.fn();
    const ui = { t: (text: string) => text } as unknown as Ui;
    const dispose = render(
        () => (
            <UiProvider value={ui}>
                <ImportTags
                    view={{ name: 'Alice', existing: [chip('old')], fresh: [chip('new')], folders: [chip('folder')] }}
                    answer={answer}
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
    return { host, answer };
}
test('import returns data selections and the remembered mode after chip removal', () => {
    const s = mount();
    s.host.querySelector<HTMLButtonElement>('#old button')!.click();
    flush();
    const remember = s.host.querySelector<HTMLInputElement>('#import_remember_option')!;
    remember.checked = true;
    remember.dispatchEvent(new Event('change', { bubbles: true }));
    flush();
    s.host.querySelector<HTMLButtonElement>('.popup-button-ok')!.click();
    expect(s.answer).toHaveBeenCalledExactlyOnceWith({ mode: 'selected', names: ['new', 'folder'], remember: true });
});
test('existing imports include folders and native cancellation returns no selection', () => {
    const s = mount();
    [...s.host.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent === 'Import Existing')!
        .click();
    expect(s.answer).toHaveBeenCalledWith({ mode: 'existing', names: ['old', 'folder'], remember: false });
    s.host.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(s.answer).toHaveBeenLastCalledWith(null);
});
