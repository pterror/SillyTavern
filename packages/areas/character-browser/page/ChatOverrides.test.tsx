import { render } from '@solidjs/web';
import { flush } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { UiProvider } from '@st/page/context';
import type { Ui } from '@st/page/context';
import { ChatOverrides } from './ChatOverrides.tsx';
import type { OverridePorts } from './ChatOverrides.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});
function mount() {
    const host = document.createElement('div');
    document.body.append(host);
    const answer = vi.fn(),
        stop = vi.fn();
    const editors: { change: (text: string) => void; update: ReturnType<typeof vi.fn> }[] = [];
    const ports: OverridePorts = () => ({
        changed() {},
        image: () => false,
        editAt: () => 0,
        reader: () => ({ show() {}, stop() {} }),
        editor: (_host, _text, _at, change) => {
            const update = vi.fn();
            editors.push({ change, update });
            return { update, stop };
        },
    });
    const initial = { scenario: 'Original scenario', examples: 'Original examples', system_prompt: 'Original prompt' };
    const ui = { t: (text: string) => text } as unknown as Ui;
    const dispose = render(
        () => (
            <UiProvider value={ui}>
                <ChatOverrides initial={initial} group={false} ports={ports} answer={answer} />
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
    return { host, initial, answer, editors, stop, click };
}
test('override edits are local data and only confirmation returns them', () => {
    const s = mount();
    s.click('.chat_scenario .fa-pencil');
    s.editors[0]!.change('Edited scenario');
    expect(s.answer).not.toHaveBeenCalled();
    s.click('dialog .popup-button-ok');
    expect(s.answer).toHaveBeenCalledExactlyOnceWith({ ...s.initial, scenario: 'Edited scenario' });
});
test('expanded and inline editors share values without replacing the inline edit', () => {
    const s = mount();
    s.click('.chat_scenario .fa-pencil');
    s.click('section[aria-label="Scenario"] .fa-maximize');
    s.editors[1]!.change('Expanded edit');
    expect(s.editors[0]!.update).toHaveBeenLastCalledWith('Expanded edit');
    expect(s.stop).not.toHaveBeenCalled();
    const dialogs = s.host.querySelectorAll('dialog');
    dialogs[1]!.dispatchEvent(new Event('cancel', { cancelable: true }));
    flush();
    expect(s.stop).toHaveBeenCalledTimes(1);
    s.click('dialog .popup-button-cancel');
    expect(s.answer).toHaveBeenCalledExactlyOnceWith(null);
});
test('confirmed removal clears all drafts and disposes active edit sessions', () => {
    const s = mount();
    s.click('.chat_scenario .fa-pencil');
    s.editors[0]!.change('Unsaved');
    s.click('.remove_scenario_override');
    s.host
        .querySelectorAll<HTMLDialogElement>('dialog')[1]!
        .querySelector<HTMLButtonElement>('.popup-button-ok')!
        .click();
    flush();
    expect(s.stop).toHaveBeenCalledTimes(1);
    s.click('dialog .popup-button-ok');
    expect(s.answer).toHaveBeenCalledExactlyOnceWith({ scenario: '', examples: '', system_prompt: '' });
});
