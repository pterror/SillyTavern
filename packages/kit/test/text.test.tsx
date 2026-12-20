import { afterEach, expect, test } from 'vite-plus/test';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import { toElement } from '../src/host.ts';
import { Stack } from '../src/index.ts';
import { TextView } from '../src/text.tsx';
import { drawChild } from '../src/view.ts';
import { mount } from './mount.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

test('a Text is drawn with its marks and holes, and redrawn when the language changes', () => {
    const name = 'Seraphina' as Data;
    const m = mount(() => <TextView text={text`Talk to *${name}* with [keys:chat.send] (${1500} tokens)`} />, {
        'chat.send': { label: text`Send`, run: () => undefined },
    });
    cleanups.push(m.dispose);
    expect(m.host.textContent).toBe('Talk to Seraphina with Ctrl+K (1,500 tokens)');
    expect(m.host.querySelector('em')?.textContent).toBe('Seraphina');
    expect(m.host.querySelector('kbd')?.textContent).toBe('Ctrl+K');
    m.translate({ 'Talk to *${0}* with [keys:chat.send] (${1} tokens)': 'Sprich mit *${0}* (${1} Token)' });
    expect(m.host.textContent).toBe('Sprich mit Seraphina (1,500 Token)');
});

test('the kit draws Views and Texts, and refuses strings, numbers and DOM nodes', () => {
    expect(() => drawChild('Save')).toThrow(TypeError);
    expect(() => drawChild(3)).toThrow(TypeError);
    expect(() => drawChild(document.createElement('div'))).toThrow(TypeError);
    const m = mount(() => toElement(Stack({ children: [text`One`, false, [text`Two`]] })));
    cleanups.push(m.dispose);
    expect(m.host.querySelector('[data-kit=stack]')?.textContent).toBe('OneTwo');
});
