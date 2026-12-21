import { createSignal, flush } from 'solid-js';
import { expect, test } from 'vite-plus/test';
import type { Client } from '@st/page/client';
import { TOKENS_VIEW } from '../../protocol.ts';
import type { TokensView } from '../../protocol.ts';
import { applyTokens } from '../../tokens.ts';

test('applyTokens sets each resolved custom property, and removes one no longer resolved', () => {
    const [tokens, setTokens] = createSignal<TokensView | undefined>(undefined);
    const asked: string[] = [];
    const client = {
        view: (name: string) => {
            asked.push(name);
            return tokens;
        },
    } as unknown as Client;
    const target = document.createElement('div');
    target.style.setProperty('--st-thumbnail', '90px');
    const stop = applyTokens(client, target);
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
