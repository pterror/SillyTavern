import { createSignal, flush } from 'solid-js';
import { expect, test } from 'vite-plus/test';
import type { Client } from '@st/page/client';
import { TOKENS_VIEW } from '../../protocol.ts';
import type { TokensView } from '../../protocol.ts';
import { applyTokens } from '../../tokens.ts';

function standIn() {
    const [tokens, setTokens] = createSignal<TokensView | undefined>(undefined);
    const asked: string[] = [];
    const client = {
        view: (name: string) => {
            asked.push(name);
            return tokens;
        },
    } as unknown as Client;
    return { client, asked, setTokens };
}

test('applyTokens sets each resolved custom property, and removes one no longer resolved', () => {
    const { client, asked, setTokens } = standIn();
    const target = document.createElement('div');
    target.style.setProperty('--st-thumbnail', '90px');
    const { stop } = applyTokens(client, target, () => '');
    flush();
    expect(asked).toEqual([TOKENS_VIEW]);
    expect(target.style.getPropertyValue('--st-thumbnail')).toBe('90px');
    setTokens({ '--st-thumbnail': '200px', '--SmartThemeBodyColor': 'rgb(1, 2, 3)' });
    flush();
    expect(target.style.getPropertyValue('--st-thumbnail')).toBe('200px');
    expect(target.style.getPropertyValue('--SmartThemeBodyColor')).toBe('rgb(1, 2, 3)');
    setTokens({ '--SmartThemeBodyColor': 'rgb(4, 5, 6)' });
    flush();
    expect(target.style.getPropertyValue('--st-thumbnail')).toBe('');
    expect(target.style.getPropertyValue('--SmartThemeBodyColor')).toBe('rgb(4, 5, 6)');
    stop();
    setTokens({});
    flush();
    expect(target.style.getPropertyValue('--SmartThemeBodyColor')).toBe('rgb(4, 5, 6)');
});

test('applyTokens shows a preview over the resolved value until it ends, through changes of the view', () => {
    const { client, setTokens } = standIn();
    const target = document.createElement('div');
    const { preview } = applyTokens(client, target, () => '');
    setTokens({ '--st-thumbnail': '128px', '--fontScale': '1' });
    flush();
    preview('--st-thumbnail', '300px');
    flush();
    expect(target.style.getPropertyValue('--st-thumbnail')).toBe('300px');
    setTokens({ '--st-thumbnail': '128px', '--fontScale': '1.2' });
    flush();
    expect(target.style.getPropertyValue('--st-thumbnail')).toBe('300px');
    expect(target.style.getPropertyValue('--fontScale')).toBe('1.2');
    setTokens({ '--st-thumbnail': '300px', '--fontScale': '1.2' });
    preview('--st-thumbnail', null);
    flush();
    expect(target.style.getPropertyValue('--st-thumbnail')).toBe('300px');
    preview('--fontScale', '0.8');
    flush();
    preview('--fontScale', null);
    flush();
    expect(target.style.getPropertyValue('--fontScale')).toBe('1.2');
});

test('applyTokens sets the color scheme by whether the surface is darker than the text, previews included', () => {
    const { client, setTokens } = standIn();
    const target = document.createElement('div');
    const { preview } = applyTokens(client, target, (property) => target.style.getPropertyValue(property));
    const scheme = () => target.style.getPropertyValue('color-scheme');
    flush();
    expect(scheme()).toBe('');
    setTokens({ '--st-surface': 'rgb(20, 20, 20)', '--st-text': 'rgb(220, 220, 210)' });
    flush();
    expect(scheme()).toBe('only dark');
    preview('--st-surface', 'oklch(0.98 0.01 90)');
    flush();
    expect(scheme()).toBe('only light');
    preview('--st-surface', null);
    flush();
    expect(scheme()).toBe('only dark');
});
