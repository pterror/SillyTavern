import { render } from '@solidjs/web';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { UiProvider } from '@st/page/context';
import type { Ui } from '@st/page/context';
import { CharacterField, CharacterFieldControls, createCharacterField } from './CharacterField.tsx';
import type { FieldConfig, FieldPorts, FieldView } from './CharacterField.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});
function mount() {
    const host = document.createElement('div');
    document.body.append(host);
    const state = createCharacterField();
    const readerStop = vi.fn(),
        editorStop = vi.fn(),
        show = vi.fn(),
        counted = vi.fn();
    const old: FieldPorts = {
        action: vi.fn(),
        original: vi.fn(),
        editAt: vi.fn(() => 2),
        image: vi.fn(() => false),
        reader: vi.fn(() => ({ show, stop: readerStop })),
        editor: vi.fn(() => ({ focus() {}, text: () => '', save: async () => {}, stop: editorStop })),
        count: vi.fn(() => ({ show: counted, stop: () => {} })),
    };
    const config: FieldConfig = {
        originalHost: null,
        id: 'description_textarea',
        controls: host,
        host,
        panel: host,
        previewId: 'preview',
        previewClass: '',
        placeholder: 'Empty',
        original: false,
    };
    const ui = { t: (text: string) => text } as unknown as Ui;
    const dispose = render(
        () => (
            <UiProvider value={ui}>
                <CharacterFieldControls config={config} state={state} old={old} />
                <CharacterField config={config} state={state} old={old} />
            </UiProvider>
        ),
        host,
    );
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    const view: FieldView = {
        owner: 'one',
        at: 0,
        body: 'first',
        editing: false,
        saving: false,
        draft: false,
        original: false,
        customOriginal: false,
        originalBusy: false,
        expanded: false,
    };
    state.show(view);
    return { host, state, view, old, readerStop, editorStop, show, counted };
}
test('updates readers in place and keeps editors while typing', () => {
    const s = mount();
    expect(s.old.reader).toHaveBeenCalledTimes(1);
    s.state.show({ ...s.view, body: 'second' });
    expect(s.old.reader).toHaveBeenCalledTimes(1);
    expect(s.show).toHaveBeenLastCalledWith('second');
    s.state.show({ ...s.view, editing: true });
    expect(s.readerStop).toHaveBeenCalledTimes(1);
    expect(s.old.editor).toHaveBeenCalledTimes(1);
    s.state.show({ ...s.view, editing: true, body: 'typed', expanded: true });
    expect(s.old.editor).toHaveBeenCalledTimes(1);
    expect(s.editorStop).not.toHaveBeenCalled();
    s.state.show({ ...s.view, owner: 'two' });
    expect(s.editorStop).toHaveBeenCalledTimes(1);
    expect(s.old.reader).toHaveBeenCalledTimes(2);
});
test('prefers image activation over click-to-edit', () => {
    const s = mount();
    vi.mocked(s.old.image).mockReturnValue(true);
    s.host.querySelector<HTMLElement>('#preview')!.click();
    expect(s.old.editAt).not.toHaveBeenCalled();
    expect(s.old.action).not.toHaveBeenCalled();
    vi.mocked(s.old.image).mockReturnValue(false);
    s.host.querySelector<HTMLElement>('#preview')!.click();
    expect(s.old.action).toHaveBeenCalledWith('description_textarea', 'edit', 2);
});
test('shows the count of the field in the same place while it is read and while it is edited', () => {
    const s = mount();
    const slot = s.host.querySelector('.character_field_count');
    expect(s.old.count).toHaveBeenCalledExactlyOnceWith(slot, 'description_textarea');
    expect(s.counted).toHaveBeenLastCalledWith('first', undefined);
    s.state.show({ ...s.view, editing: true, body: 'typed' });
    expect(s.counted).toHaveBeenLastCalledWith('typed', undefined);
    s.state.show({ ...s.view, body: 'saved' });
    expect(s.counted).toHaveBeenLastCalledWith('saved', undefined);
    expect(s.host.querySelector('.character_field_count')).toBe(slot);
    expect(s.old.count).toHaveBeenCalledTimes(1);
});
