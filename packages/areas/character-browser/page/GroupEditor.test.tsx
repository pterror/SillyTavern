import { render } from '@solidjs/web';
import { flush } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { UiProvider } from '@st/page/context';
import type { Ui } from '@st/page/context';
import { GroupEditor, createGroupEditor } from './GroupEditor.tsx';
import type { GroupEditorView } from './GroupEditor.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const initial: GroupEditorView = {
    session: 1,
    id: 'first',
    name: 'First',
    members: 1,
    activation_strategy: 0,
    generation_mode: 1,
    generation_mode_join_prefix: 'Before',
    generation_mode_join_suffix: 'After',
    allow_self_responses: false,
    auto_mode_delay: 5,
    fav: false,
    auto: false,
    customAvatar: false,
    avatar: { images: ['/avatar.png'], custom: true },
    missing: [],
    lore: '',
    media: 'global',
    mediaGlobal: false,
    activeChat: false,
};

test('snapshots retain focused fields while a different editor session disposes its text widgets', () => {
    const state = createGroupEditor();
    const disposeText = vi.fn();
    const old = {
        lore: vi.fn(async () => {}),
        media: vi.fn(async () => {}),
        text: vi.fn(() => disposeText),
        change: vi.fn(async () => {}),
        auto: vi.fn(),
        action: vi.fn(async () => {}),
        upload: vi.fn(async () => {}),
        removeMissing: vi.fn(async () => {}),
    };
    const host = document.createElement('div');
    document.body.append(host);
    const ui = { t: (text: string) => text } as unknown as Ui;
    const dispose = render(
        () => (
            <UiProvider value={ui}>
                <GroupEditor state={state} old={old} tags={() => null} worlds={() => []} />
            </UiProvider>
        ),
        host,
    );
    cleanups.push(() => {
        dispose();
        host.remove();
    });
    state.show(initial);
    flush();
    const input = host.querySelector<HTMLInputElement>('#rm_group_chat_name')!;
    input.focus();
    input.value = 'Typed';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(old.change).toHaveBeenCalledWith({ name: 'Typed' });
    state.show({ ...initial, name: 'Typed', fav: true });
    flush();
    expect(host.querySelector('#rm_group_chat_name')).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(old.text).toHaveBeenCalledTimes(2);
    expect(disposeText).not.toHaveBeenCalled();
    state.show({ ...initial, session: 2, id: 'second', name: 'Second' });
    flush();
    expect(disposeText).toHaveBeenCalledTimes(2);
    expect(host.querySelector('#rm_group_chat_name')).not.toBe(input);
    expect(old.text).toHaveBeenCalledTimes(4);
    state.show({ ...initial, session: 2, generation_mode: 0 });
    flush();
    expect(disposeText).toHaveBeenCalledTimes(4);
});
