import { flush as flushSync } from 'solid-js';
import { createSignal } from 'solid-js';
import { render } from '@solidjs/web';
import { expect, test } from 'vite-plus/test';
import type { Named } from '@st/protocol/name-styles';
import { Name, inlineName, nameElement } from '../src/name.tsx';

const ilse: Named = { thing: '42', text: 'Ilse Varro', labelKind: 'name' };

test("renders a style box around one span with the thing's class", () => {
    const host = document.createElement('div');
    const [named, setNamed] = createSignal<Named>(ilse);
    const dispose = render(() => <Name named={named()} />, host);
    const box = host.firstElementChild;
    const span = box?.firstElementChild;
    expect(host.children).toHaveLength(1);
    expect(box?.className).toBe('name-box name-style-box-42');
    expect(box?.children).toHaveLength(1);
    expect(span?.className).toBe('named named-name name-style-42');
    expect(span?.getAttribute('data-thing')).toBe('42');
    expect(span?.textContent).toBe('Ilse Varro');
    expect(span?.getAttribute('style')).toBeNull();
    setNamed({ thing: '43', text: 'The tide goes out', labelKind: 'excerpt' });
    flushSync();
    expect(host.firstElementChild).toBe(box);
    expect(box?.className).toBe('name-box name-style-box-43');
    expect(span?.className).toBe('named named-excerpt name-style-43');
    expect(span?.textContent).toBe('The tide goes out');
    dispose();
});

test('renders the picture on both sides and marks selection', () => {
    const host = document.createElement('div');
    const [selected, setSelected] = createSignal(false);
    const dispose = render(() => <Name named={ilse} picture="/thumb/ilse.png" selected={selected()} />, host);
    const box = host.firstElementChild as HTMLElement;
    expect([...box.children].map((c) => c.className)).toEqual([
        'name-picture name-picture-before',
        'named named-name name-style-42',
        'name-picture name-picture-after',
    ]);
    expect(box.querySelector('.name-picture')?.getAttribute('style')).toBe('--name-picture: url("/thumb/ilse.png");');
    expect(box.querySelector('.named')?.hasAttribute('data-selected')).toBe(false);
    setSelected(true);
    flushSync();
    expect(box.querySelector('.named')?.hasAttribute('data-selected')).toBe(true);
    dispose();
});

const shape = (node: Element): unknown => ({
    tag: node.tagName,
    attributes: Object.fromEntries([...node.attributes].map((a) => [a.name, a.value])),
    text: node.children.length === 0 ? node.textContent : null,
    children: [...node.children].map(shape),
});

test('renders the same markup with nameElement as the component', () => {
    for (const options of [
        {},
        { picture: '/thumb/ilse.png' },
        { selected: true },
        { picture: '/p.png', selected: true },
    ]) {
        const host = document.createElement('div');
        const dispose = render(() => <Name named={ilse} {...options} />, host);
        expect(shape(nameElement(ilse, options))).toEqual(shape(host.firstElementChild as Element));
        dispose();
    }
});

test('wraps an inline name in a style box with its picture', () => {
    expect(inlineName('42', '/stored-images/a.png')).toEqual([
        {
            class: 'name-box name-style-box-42 name-inline',
            attributes: { style: '--name-picture: url("/stored-images/a.png")' },
        },
        { class: 'named named-name name-style-42', attributes: { 'data-thing': '42' } },
    ]);
    expect(inlineName('42', null)[0].attributes).toEqual({});
});
