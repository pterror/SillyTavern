import { createSignal, flush } from 'solid-js';
import { afterEach, expect, test } from 'vite-plus/test';
import { text } from '@st/protocol/text';
import { createComponent, memo, Show } from '../src/compiled.ts';
import { toElement } from '../src/host.ts';
import { Note, Stack, TextField } from '../src/index.ts';
import type { View } from '../src/view.ts';
import { mount, view } from './mount.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const field = () => view(TextField, { label: text`Probe`, value: 'x', onChange: () => {} });

// What the compiler makes of `<Stack><Show when={count()}>{(n) => <Note …/>}</Show>{child}</Stack>`, with `child`
// a component (`<TextField …/>`) or a call (`{field()}`, a hole: `memo(() => field())`).
function drawn(child: 'component' | 'call') {
    const [count, setCount] = createSignal<number | null>(null);
    const m = mount(() =>
        toElement(
            view(Stack, {
                get children() {
                    return [
                        createComponent(Show as never, {
                            get when() {
                                return count();
                            },
                            children: (n: () => number) => view(Note, { text: text`~${n()} tokens` }),
                        }),
                        child === 'component' ? field() : memo(() => field()),
                    ] as unknown as View;
                },
            }),
        ),
    );
    cleanups.push(m.dispose);
    return { host: m.host, setCount };
}

for (const child of ['component', 'call'] as const) {
    test(`content drawn by a ${child} isn't drawn anew when a sibling Show first shows`, () => {
        const { host, setCount } = drawn(child);
        const input = host.querySelector('input');
        expect(input).not.toBeNull();
        setCount(2);
        flush();
        expect(host.textContent).toContain('~2 tokens');
        expect(host.querySelector('input')).toBe(input);
        setCount(null);
        flush();
        expect(host.textContent).not.toContain('tokens');
        expect(host.querySelector('input')).toBe(input);
    });
}
