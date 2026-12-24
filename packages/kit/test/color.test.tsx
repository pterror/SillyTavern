import { flush } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { text } from '@st/protocol/text';
import { formatColor, lightnessOf, parseColor } from '../src/color.ts';
import { ColorField } from '../src/color-field.tsx';
import { mount, nameOf, press } from './mount.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

test('a color is written back in the notation it was read in', () => {
    for (const css of [
        '#ff8800',
        '#ff880080',
        'rgb(255, 136, 0)',
        'rgba(255, 136, 0, 0.5)',
        'rgb(255 136 0 / 0.5)',
        'oklch(0.75 0.18 55.2)',
    ]) {
        const parsed = parseColor(css);
        expect(parsed).not.toBeNull();
        expect(formatColor(parsed!.color, parsed!.notation)).toBe(css);
    }
    const short = parseColor('#f80')!;
    expect(formatColor(short.color, short.notation)).toBe('#ff8800');
});

test('lightnessOf reads a color alike in every form a computed color has', () => {
    // rgb(255 136 0) as Chromium converts it to each form.
    for (const css of [
        'rgb(255, 136, 0)',
        'lab(69.3971 41.7189 75.6625)',
        'lch(69.3971 86.4019 61.1284)',
        'oklab(0.744208 0.100135 0.151013)',
        'oklch(0.744208 0.181196 56.452)',
        'color(srgb 1 0.533333 0)',
        'color(srgb-linear 1 0.246201 7.45058e-9)',
        'color(display-p3 0.938755 0.557513 0.205645)',
        'color(display-p3-linear 0.866292 0.271189 0.0348908)',
        'color(a98-rgb 0.895974 0.528793 0.12401)',
        'color(prophoto-rgb 0.760308 0.524863 0.180375)',
        'color(rec2020 0.842123 0.535802 0.153192)',
        'color(xyz-d65 0.500474 0.388717 0.0486583)',
        'color(xyz-d50 0.530889 0.398984 0.0378164)',
    ]) {
        expect(lightnessOf(css)?.l, css).toBeCloseTo(0.744208, 3);
    }
    expect(lightnessOf('lab(0 0 0 / 0.25)')).toEqual({ l: 0, alpha: 0.25 });
    expect(lightnessOf('oklch(0.9 none none / none)')).toEqual({ l: 0.9, alpha: 0 });
    for (const css of ['', 'orange', 'color(--own 1 1 1)', 'color(constructor 1 1 1)']) {
        expect(lightnessOf(css), css).toBeNull();
    }
});

test('ColorField’s sliders send the color in its stored notation', async () => {
    const sent: string[] = [];
    const m = mount(() => (
        <ColorField label={text`Accent`} value="rgba(255, 136, 0, 0.5)" onChange={(next) => void sent.push(next)} />
    ));
    cleanups.push(m.dispose);
    const adjust = [...m.host.querySelectorAll('button')].find((button) => nameOf(button) === 'Adjust')!;
    press(adjust, 'Enter');
    const opacity = [...m.host.querySelectorAll('[role=slider]')].find((slider) => nameOf(slider) === 'Opacity')!;
    press(opacity, 'ArrowRight');
    flush();
    await vi.waitFor(() => expect(sent).toEqual(['rgba(255, 136, 0, 0.51)']));
});
