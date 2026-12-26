import { createSignal } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
    NAME_STYLE_FORCE_MESSAGE_HOVER_CLASS,
    NAME_STYLE_FORCE_WORD_HOVER_CLASS,
    NAME_STYLE_STILL_CLASS,
    TRIGGER_MARK_CLASS,
} from '@st/protocol/name-styles';
import type { PictureCrop as Crop } from '@st/protocol/name-styles';
import { data } from '@st/protocol/test-data';
import { text } from '@st/protocol/text';
import * as Kit from '../src/index.ts';
import { NameSample, StyleSample } from '../src/name-sample.tsx';
import { PictureCrop } from '../src/picture-crop.tsx';
import { ShapedCrop } from '../src/shaped-crop.tsx';
import { toElement } from '../src/host.ts';
import { deferred, mount, nameOf, press, settle, view } from './mount.tsx';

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

test('a still NameSample stops its motion, the style’s and any drawn over it', () => {
    const m = mounted(() => (
        <NameSample
            name={data('Rogue')}
            thing="7"
            still
            declarations={[
                { property: 'animation-name', value: 'name-style-breathe' },
                { property: 'color', value: 'rgb(1, 2, 3)' },
            ]}
        />
    ));
    const sample = m.host.querySelector('[data-kit=name-sample]')!;
    const name = m.host.querySelector('[data-thing="7"]') as HTMLElement;
    expect(sample.classList.contains(NAME_STYLE_STILL_CLASS)).toBe(true);
    expect(name.style.getPropertyValue('animation-name')).toBe('');
    expect(name.style.getPropertyValue('color')).toBe('rgb(1, 2, 3)');
});

test('KeyHighlight marks its words as chat marks a matched key, and a Card draws its title over its line', () => {
    const m = mounted(() =>
        toElement(
            view(Kit.Inline, {
                children: [
                    text`Then we go to `,
                    view(Kit.KeyHighlight, { children: view(Kit.NameSample, { name: data('Rogue'), thing: '7' }) }),
                    text`.`,
                    view(Kit.Card, { picture: '/thumb/rogue.png', title: text`Rogue`, meta: text`Character` }),
                ],
            }),
        ),
    );
    const mark = m.host.querySelector('[data-kit=key-highlight]')!;
    expect(mark.classList.contains(TRIGGER_MARK_CLASS)).toBe(true);
    expect(mark.textContent).toBe('Rogue');
    expect(m.host.querySelector('[data-kit=inline]')?.textContent).toBe('Then we go to Rogue.RogueCharacter');
    const picture = m.host.querySelector('[data-kit=card] [data-part=picture]') as HTMLElement;
    expect(picture.style.getPropertyValue('background-image')).toContain('/thumb/rogue.png');
    expect(picture.getAttribute('aria-hidden')).toBe('true');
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

test('ShapedCrop keeps its shape and stays in the picture, moved and resized by keyboard', () => {
    const [crop, setCrop] = createSignal<Crop | null>(null);
    const m = mounted(() => (
        <ShapedCrop label={text`Picture`} image="/a.png" ratio={2 / 3} value={crop()} onChange={setCrop} />
    ));
    expect(m.host.querySelector('[data-part=frame]')).toBeNull();
    const image = m.host.querySelector('img')!;
    Object.defineProperties(image, { naturalWidth: { value: 400 }, naturalHeight: { value: 300 } });
    image.dispatchEvent(new Event('load'));
    m.translate({});
    const frame = m.host.querySelector('[data-part=frame]') as HTMLElement;
    expect(nameOf(frame)).toBe('Picture');
    expect([frame.style.left, frame.style.width, frame.style.height]).toEqual(['25%', '50%', '100%']);
    expect(crop()).toBeNull();
    press(frame, 'ArrowLeft', { shiftKey: true });
    m.translate({});
    expect(crop()).toEqual({ x: 60, y: 0, width: 200, height: 300 });
    for (let i = 0; i < 9; i++) {
        press(frame, 'ArrowLeft', { shiftKey: true });
        m.translate({});
    }
    expect(crop()).toMatchObject({ x: 0, width: 200 });
    press(frame, '-', { shiftKey: true });
    m.translate({});
    expect(crop()).toEqual({ x: 10, y: 15, width: 180, height: 270 });
    press(frame, '+', { shiftKey: true });
    press(frame, '+', { shiftKey: true });
    m.translate({});
    expect(crop()).toMatchObject({ width: 200, height: 300 });
});
