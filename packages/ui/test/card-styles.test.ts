import { createStore, flush } from 'solid-js';
import { expect, test } from 'vite-plus/test';
import type { Client } from '@st/page/client';
import type { CardStylesView } from '@st/chats/protocol';
import { mountCardStyles } from '../src/card-styles.ts';

test('the app is styled by who is present in the tab, also when the view changes in place', () => {
    const [view, setView] = createStore<{ value: CardStylesView }>({
        value: { cards: [{ avatar: 'a.png', notes: 'one' }] },
    });
    const client = { view: () => () => view.value } as unknown as Client;
    const styles = document.head.querySelectorAll('style').length;
    const stop = mountCardStyles(
        document,
        () => client,
        (notes, mediaAllowed) => `/* ${notes} ${mediaAllowed} */`,
        () => ({ mediaAllowed: ([avatar]) => avatar === 'a.png', autoplay: () => false, fadesIn: () => false }),
    );
    flush();
    const style = [...document.head.querySelectorAll('style')].at(-1)!;
    expect(style.textContent).toBe('/* one true */');
    setView((now) => {
        now.value!.cards = [{ avatar: 'b.png', notes: 'two' }];
    });
    flush();
    expect(style.textContent).toBe('/* two false */');
    setView((now) => {
        now.value!.cards = [];
    });
    flush();
    expect(style.textContent).toBe('');
    stop();
    expect(document.head.querySelectorAll('style').length).toBe(styles);
});
