import { createStore, flush } from 'solid-js';
import { expect, test } from 'vite-plus/test';
import type { Client } from '@st/page/client';
import type { CardStylesView } from '@st/chats/protocol';
import { mountCardStyles } from '../src/card-styles.ts';

test('the app is styled by who is present in the tab, also when the view changes in place', () => {
    const [view, setView] = createStore<{ value: CardStylesView }>({
        value: { css: 'a { top: 0 }' },
    });
    const client = { view: () => () => view.value } as unknown as Client;
    const styles = document.head.querySelectorAll('style').length;
    const stop = mountCardStyles(document, () => client);
    flush();
    const style = [...document.head.querySelectorAll('style')].at(-1)!;
    expect(style.textContent).toBe('a { top: 0 }');
    setView((now) => {
        now.value!.css = 'b { top: 0 }';
    });
    flush();
    expect(style.textContent).toBe('b { top: 0 }');
    setView((now) => {
        now.value!.css = '';
    });
    flush();
    expect(style.textContent).toBe('');
    stop();
    expect(document.head.querySelectorAll('style').length).toBe(styles);
});
