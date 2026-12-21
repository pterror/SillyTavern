import { afterEach, expect, test } from 'vite-plus/test';
import { flush } from 'solid-js';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import { Button } from '../src/button.tsx';
import { Feed } from '../src/feed.tsx';
import { component } from '../src/view.ts';
import { mount, nameOf } from './mount.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const ButtonView = component(Button);

test('a feed draws each article named by its title, holding its controls', async () => {
    const m = mount(() => (
        <Feed
            label={text`Swipes`}
            items={['a', 'b']}
            title={(id) => text`Swipe ${id as Data}`}
            article={(id) => ButtonView({ label: text`Copy ${id as Data}` })}
            start="b"
        />
    ));
    cleanups.push(m.dispose);
    flush();
    await Promise.resolve();
    const feed = m.host.querySelector('[role=feed]')!;
    expect(feed.getAttribute('aria-label')).toBe('Swipes');
    const articles = [...feed.querySelectorAll('[role=article]')];
    expect(articles.map((each) => nameOf(each))).toEqual(['Swipe a', 'Swipe b']);
    expect(articles.map((each) => each.getAttribute('tabindex'))).toEqual(['-1', '0']);
    expect(articles[1]!.querySelector('button')?.textContent).toContain('Copy b');
});
