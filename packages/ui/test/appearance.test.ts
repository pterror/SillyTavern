import { createRoot, createSignal, flush } from 'solid-js';
import { beforeEach, expect, test, vi } from 'vite-plus/test';
import type { Client } from '@st/page/client';
import type { AppliedView } from '@st/settings/protocol';
import type { AppliedTokens } from '@st/settings/tokens';
import { createAppearance } from '../src/appearance.ts';

beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {} }));
});

function clientWith(initial: AppliedView) {
    const [view, set] = createSignal<AppliedView>(initial);
    return { client: { view: () => view } as unknown as Client, set };
}

function appearanceOf(client: Client) {
    const tokens: AppliedTokens = { stop: () => {}, preview: () => {}, value: () => undefined };
    const placed: string[] = [];
    const appearance = createAppearance({
        document,
        client,
        home: client,
        tokens,
        background: document.createElement('div'),
        placeNotices: (place) => void placed.push(place),
    });
    flush();
    return { ...appearance, placed };
}

test('media from other sites load by who is present: forbidding outweighs allowing, and that the setting for all', () => {
    const { client, set } = clientWith({
        external_media_allowed_overrides: ['allowed.png'],
        external_media_forbidden_overrides: ['forbidden.png'],
    });
    const { mediaAllowed } = appearanceOf(client).textsInWindow;
    expect(mediaAllowed([])).toBe(false);
    expect(mediaAllowed(['allowed.png', 'other.png'])).toBe(true);
    expect(mediaAllowed(['allowed.png', 'forbidden.png'])).toBe(false);
    set({ forbid_external_media: false, external_media_forbidden_overrides: ['forbidden.png'] });
    flush();
    expect(mediaAllowed(['other.png'])).toBe(true);
    expect(mediaAllowed(['forbidden.png'])).toBe(false);
});

test('a page tab looks as its own settings say, the window as the acting tab’s, and what doesn’t fit is the default', () => {
    const ofWindow = clientWith({ 'theme/avatar_style': 'square', 'theme/toastr_position': 'bottom_left' });
    const ofTab = clientWith({ 'theme/avatar_style': 'rounded', 'theme/chat_display': 7, 'theme/chat_width_max': 60 });
    const appearance = appearanceOf(ofWindow.client);
    const tab = document.createElement('div');
    createRoot(() => appearance.dress(tab, ofTab.client));
    flush();
    expect(document.body.dataset['avatars']).toBe('square');
    expect(appearance.placed.at(-1)).toBe('bottom_left');
    expect({ ...tab.dataset }).toEqual({ avatars: 'rounded', messages: 'flat', nameLooks: 'on' });
    expect(tab.style.getPropertyValue('--st-chat-width')).toBe('60ch');
    ofWindow.set({ 'theme/chat_width_max': 60 });
    ofTab.set({ 'theme/chat_display': 'bubbles', 'theme/chat_width_max': 60, 'theme/message_name_looks': false });
    flush();
    expect(tab.dataset).toMatchObject({ messages: 'bubbles', nameLooks: 'off' });
    expect(tab.style.getPropertyValue('--st-chat-width')).toBe('');
});

test('media plays at the setting’s volume and follows it, until the user turns its own', () => {
    const { client, set } = clientWith({ media_volume: 40 });
    appearanceOf(client);
    const texts = document.createElement('div');
    texts.className = 'field_preview';
    const [followed, turned] = [document.createElement('audio'), document.createElement('audio')];
    const sound = document.createElement('audio');
    texts.append(followed, turned);
    document.body.append(texts, sound);
    for (const media of [followed, turned, sound]) media.dispatchEvent(new Event('play'));
    expect([followed.volume, turned.volume, sound.volume]).toEqual([0.4, 0.4, 1]);
    turned.volume = 0.1;
    set({ media_volume: 70 });
    flush();
    expect([followed.volume, turned.volume]).toEqual([0.7, 0.1]);
});
