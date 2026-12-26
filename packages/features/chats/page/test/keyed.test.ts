import { createEffect, createRoot, createSignal, flush } from 'solid-js';
import { expect, test } from 'vite-plus/test';
import { keyed } from '../keyed.ts';

test('tells a reader only of changes under its own key', () => {
    const [all, setAll] = createSignal<ReadonlyMap<string, string>>(new Map([['a', 'one']]));
    const heard: string[] = [];
    const dispose = createRoot((end) => {
        const read = keyed(all);
        for (const key of ['a', 'b'])
            createEffect(
                () => read(key),
                (value) => void heard.push(`${key} ${value}`),
            );
        return end;
    });
    flush();
    expect(heard.splice(0)).toEqual(['a one', 'b undefined']);
    flush(() =>
        setAll(
            new Map([
                ['a', 'one'],
                ['b', 'two'],
            ]),
        ),
    );
    expect(heard.splice(0)).toEqual(['b two']);
    flush(() =>
        setAll(
            new Map([
                ['a', 'three'],
                ['b', 'two'],
                ['c', 'four'],
            ]),
        ),
    );
    expect(heard.splice(0)).toEqual(['a three']);
    flush(() => setAll(new Map([['a', 'three']])));
    expect(heard.splice(0)).toEqual(['b undefined']);
    dispose();
});
