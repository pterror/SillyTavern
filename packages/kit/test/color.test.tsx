import { flush } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { text } from '@st/protocol/text';
import { formatColor, parseColor } from '../src/color.ts';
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
