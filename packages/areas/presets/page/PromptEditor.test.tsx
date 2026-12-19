import { render } from '@solidjs/web';
import { flush } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { UiProvider } from '@st/page/context';
import type { Ui } from '@st/page/context';
import { PromptEditor, createPromptEditor } from './PromptEditor.tsx';
import type { PromptDraft, PromptEditView } from './PromptEditor.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});
function mount() {
    const host = document.createElement('div');
    document.body.append(host);
    const draft: PromptDraft = {
        name: 'Main',
        role: 'system',
        content: 'Loaded',
        injection_position: 'relative',
        injection_depth: 4,
        injection_order: 100,
        injection_trigger: ['normal'],
        forbid_overrides: true,
    };
    const view: PromptEditView = {
        id: 'system_prompt',
        prefix: 'test_',
        draft,
        reset: { ...draft, name: 'Default', content: 'Default content' },
        marker: false,
        source: null,
        overridable: true,
    };
    const state = createPromptEditor(view);
    const save = vi.fn(async () => true),
        close = vi.fn(),
        stop = vi.fn();
    const ui = { t: (text: string) => text } as unknown as Ui;
    const dispose = render(
        () => (
            <UiProvider value={ui}>
                <PromptEditor
                    view={view}
                    state={state}
                    old={{
                        save,
                        close,
                        text: {
                            changed() {},
                            image: () => false,
                            editAt: () => 0,
                            reader: () => ({ show() {}, stop() {} }),
                            editor: () => ({ update() {}, stop }),
                            count: () => ({ show() {}, stop() {} }),
                        },
                    }}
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
    return { host, state, draft, save, close, stop };
}
test('applies quick content only to pristine text', () => {
    const s = mount();
    s.state.syncContent('Quick');
    expect(s.state.read().content).toBe('Quick');
    s.state.text.show('Unsaved');
    s.state.syncContent('Another quick edit');
    expect(s.state.read().content).toBe('Unsaved');
    [...s.host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Reset')!.click();
    flush();
    expect(s.state.read().content).toBe('Default content');
    expect(s.draft.content).toBe('Loaded');
    s.host.querySelector<HTMLButtonElement>('.popup-button-cancel')!.click();
    expect(s.save).not.toHaveBeenCalled();
    expect(s.close).toHaveBeenCalledTimes(1);
});
test('saves immutable data and stays open on rejection', async () => {
    const s = mount();
    s.save.mockResolvedValue(false);
    s.state.text.show('Submitted');
    const input = s.host.querySelector<HTMLInputElement>('#test_prompt_manager_popup_entry_form_name')!;
    input.value = 'Renamed';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flush();
    s.host.querySelector<HTMLButtonElement>('.popup-button-ok')!.click();
    flush();
    await Promise.resolve();
    flush();
    expect(s.save).toHaveBeenCalledExactlyOnceWith({ ...s.draft, name: 'Renamed', content: 'Submitted' });
    expect(s.close).not.toHaveBeenCalled();
    expect(s.host.querySelector('[role=alert]')?.textContent).toBe('The prompt could not be saved.');
    expect(s.state.read().injection_trigger).not.toBe(s.draft.injection_trigger);
});
