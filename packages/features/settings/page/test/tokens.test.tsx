import { createSignal, flush } from 'solid-js';
import { expect, test } from 'vite-plus/test';
import type { Client } from '@st/page/client';
import { APPLIED_VIEW } from '../../protocol.ts';
import type { AppliedView } from '../../protocol.ts';
import { applyTokens } from '../../tokens.ts';

function standIn() {
    const [applied, setApplied] = createSignal<AppliedView | undefined>(undefined);
    const asked: string[] = [];
    const client = {
        view: (name: string) => {
            asked.push(name);
            return applied;
        },
    } as unknown as Client;
    return { client, asked, setApplied };
}

// The kit's stylesheet takes its tokens from the theme's colors.
const FROM: Record<string, string> = {
    '--st-surface': '--SmartThemeBlurTintColor',
    '--st-text': '--SmartThemeBodyColor',
};
const computedOn = (target: HTMLElement) => (property: string) =>
    target.style.getPropertyValue(FROM[property] ?? property);

test('applyTokens sets each resolved custom property, and removes one no longer resolved', () => {
    const { client, asked, setApplied } = standIn();
    const target = document.createElement('div');
    target.style.setProperty('--st-thumbnail', '90px');
    const { stop } = applyTokens(client, client, target, () => '');
    flush();
    expect(new Set(asked)).toEqual(new Set([APPLIED_VIEW]));
    expect(target.style.getPropertyValue('--st-thumbnail')).toBe('90px');
    setApplied({ 'theme/thumbnail_size': 200, 'theme/main_text_color': 'rgb(1, 2, 3)', media_volume: 40 });
    flush();
    expect(target.style.getPropertyValue('--st-thumbnail')).toBe('200px');
    expect(target.style.getPropertyValue('--SmartThemeBodyColor')).toBe('rgb(1, 2, 3)');
    setApplied({ 'theme/main_text_color': 'rgb(4, 5, 6)' });
    flush();
    expect(target.style.getPropertyValue('--st-thumbnail')).toBe('');
    expect(target.style.getPropertyValue('--SmartThemeBodyColor')).toBe('rgb(4, 5, 6)');
    stop();
    setApplied({});
    flush();
    expect(target.style.getPropertyValue('--SmartThemeBodyColor')).toBe('rgb(4, 5, 6)');
});

test('applyTokens shows a preview over the resolved value until it ends, through changes of the view', () => {
    const { client, setApplied } = standIn();
    const target = document.createElement('div');
    const { preview } = applyTokens(client, client, target, () => '');
    setApplied({ 'theme/thumbnail_size': 128, 'theme/font_scale': 1 });
    flush();
    preview('--st-thumbnail', '300px');
    flush();
    expect(target.style.getPropertyValue('--st-thumbnail')).toBe('300px');
    setApplied({ 'theme/thumbnail_size': 128, 'theme/font_scale': 1.2 });
    flush();
    expect(target.style.getPropertyValue('--st-thumbnail')).toBe('300px');
    expect(target.style.getPropertyValue('--fontScale')).toBe('1.2');
    setApplied({ 'theme/thumbnail_size': 300, 'theme/font_scale': 1.2 });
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
    const { client, setApplied } = standIn();
    const target = document.createElement('div');
    const { preview } = applyTokens(client, client, target, computedOn(target));
    const scheme = () => target.style.getPropertyValue('color-scheme');
    flush();
    expect(scheme()).toBe('');
    setApplied({ 'theme/blur_tint_color': 'rgb(20, 20, 20)', 'theme/main_text_color': 'rgb(220, 220, 210)' });
    flush();
    expect(scheme()).toBe('only dark');
    preview('--SmartThemeBlurTintColor', 'oklch(0.98 0.01 90)');
    flush();
    expect(scheme()).toBe('only light');
    preview('--SmartThemeBlurTintColor', 'color(srgb 0.05 0.05 0.08)');
    flush();
    expect(scheme()).toBe('only dark');
    preview('--SmartThemeBlurTintColor', 'lab(97 0 4)');
    flush();
    expect(scheme()).toBe('only light');
    preview('--SmartThemeBlurTintColor', null);
    flush();
    expect(scheme()).toBe('only dark');
});

test('a translucent surface counts by its opacity: the text decides the color scheme of a nearly clear one', () => {
    const { client, setApplied } = standIn();
    const target = document.createElement('div');
    applyTokens(client, client, target, computedOn(target));
    const schemeWith = (surface: string, text: string) => {
        setApplied({ 'theme/blur_tint_color': surface, 'theme/main_text_color': text });
        flush();
        return target.style.getPropertyValue('color-scheme');
    };
    expect(schemeWith('rgba(23, 30, 33, 0.61)', 'rgb(171, 198, 223)')).toBe('only dark');
    expect(schemeWith('rgba(255, 255, 255, 0.1)', 'rgb(220, 220, 210)')).toBe('only dark');
    expect(schemeWith('rgba(250, 248, 240, 0.6)', 'rgb(30, 30, 30)')).toBe('only light');
    expect(schemeWith('rgba(0, 0, 0, 0.1)', 'rgb(30, 30, 30)')).toBe('only light');
});
