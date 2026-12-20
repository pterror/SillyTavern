import { createSignal } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { NAME_STYLE_FORCE_MESSAGE_HOVER_CLASS, NAME_STYLE_FORCE_WORD_HOVER_CLASS } from '@st/protocol/name-styles';
import type { PictureCrop as Crop } from '@st/protocol/name-styles';
import { data } from '@st/protocol/test-data';
import { text } from '@st/protocol/text';
import { NameSample, StyleSample } from '../src/name-sample.tsx';
import { PictureCrop } from '../src/picture-crop.tsx';
import { deferred, mount, nameOf, press, settle } from './mount.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

function mounted(...args: Parameters<typeof mount>) {
    const m = mount(...args);
    cleanups.push(m.dispose);
    return m;
}

test('NameSample forces its state and the ones below, and draws the declarations over the style', () => {
    const [state, setState] = createSignal<'rest' | 'wordHover' | 'selected'>('rest');
    const m = mounted(() => (
        <NameSample
            name={data('Rogue')}
            thing="7"
            state={state()}
            declarations={[{ property: 'color', value: 'rgb(1, 2, 3)' }]}
        />
    ));
    const sample = m.host.querySelector('[data-kit=name-sample]')!;
    const name = m.host.querySelector('[data-thing="7"]') as HTMLElement;
    expect(name.textContent).toBe('Rogue');
    expect(name.style.getPropertyValue('color')).toBe('rgb(1, 2, 3)');
    expect(sample.classList.contains(NAME_STYLE_FORCE_MESSAGE_HOVER_CLASS)).toBe(false);
    setState('wordHover');
    m.translate({});
    expect(sample.classList.contains(NAME_STYLE_FORCE_MESSAGE_HOVER_CLASS)).toBe(true);
    expect(sample.classList.contains(NAME_STYLE_FORCE_WORD_HOVER_CLASS)).toBe(true);
    expect(name.hasAttribute('data-selected')).toBe(false);
    setState('selected');
    m.translate({});
    expect(name.hasAttribute('data-selected')).toBe(true);
});

test('StyleSample draws its text in its declarations', () => {
    const [declarations, setDeclarations] = createSignal([{ property: 'color', value: 'rgb(1, 2, 3)' }]);
    const m = mounted(() => <StyleSample text={text`Aa`} declarations={declarations()} />);
    const sample = m.host.querySelector('[data-kit=style-sample]') as HTMLElement;
    expect(sample.textContent).toBe('Aa');
    expect(sample.style.getPropertyValue('color')).toBe('rgb(1, 2, 3)');
    setDeclarations([{ property: 'letter-spacing', value: '2px' }]);
    m.translate({});
    expect(sample.style.getPropertyValue('color')).toBe('');
    expect(sample.style.getPropertyValue('letter-spacing')).toBe('2px');
});

test('PictureCrop moves its frame by keyboard, keeping quick moves while each is saved, within the picture', async () => {
    const [crop, setCrop] = createSignal<Crop>({ x: 0.5, y: 0.1, width: 0.4, height: 0.4 });
    const sent: { next: Crop; saved: ReturnType<typeof deferred> }[] = [];
    const m = mounted(() => (
        <PictureCrop
            label={text`Name picture`}
            image="/a.png"
            value={crop()}
            onChange={(next) => {
                const saved = deferred();
                sent.push({ next, saved });
                return saved.promise.then(() => setCrop({ ...next }));
            }}
        />
    ));
    const frame = m.host.querySelector('[data-part=frame]') as HTMLElement;
    expect(nameOf(frame)).toBe('Name picture');
    press(frame, 'ArrowRight');
    press(frame, 'ArrowRight');
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    sent[0]!.saved.resolve();
    await settle();
    expect(frame.style.left).toBe('52%');
    press(frame, 'ArrowRight', { shiftKey: true });
    await vi.waitFor(() => expect(sent).toHaveLength(3));
    expect(sent.map((each) => Math.round(each.next.x * 100))).toEqual([51, 52, 60]);
    expect(sent[2]!.next.y).toBe(0.1);
});
