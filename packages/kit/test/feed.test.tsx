import { afterEach, expect, test } from 'vite-plus/test';
import { createSignal, flush } from 'solid-js';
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

test('a feed marks articles in a strip at their share of the order, and gives reorderable ones a handle', async () => {
    const m = mount(() => (
        <Feed
            label={text`Swipes`}
            items={['a', 'b', 'c', 'd']}
            title={(id) => text`Swipe ${id as Data}`}
            article={() => null}
            marks={[{ id: 'b' }, { id: 'c', current: true }]}
            reorder={{ can: (id) => id !== 'a', onto: () => true, move: () => {} }}
        />
    ));
    cleanups.push(m.dispose);
    flush();
    await Promise.resolve();
    const marks = [...m.host.querySelectorAll<HTMLElement>('[data-part=mark]')];
    expect(marks.map((mark) => [mark.style.insetBlockStart, mark.hasAttribute('data-current')])).toEqual([
        ['25%', false],
        ['50%', true],
    ]);
    const handles = [...m.host.querySelectorAll('[role=article]')].map(
        (article) => article.querySelector('[data-part=drag]') !== null,
    );
    expect(handles).toEqual([false, true, true, true]);
    expect(nameOf(m.host.querySelectorAll('[role=article]')[1]!)).toBe('Swipe b');
});

test('a feed reveals an article each time one is given', async () => {
    const [reveal, setReveal] = createSignal<{ id: string } | null>(null);
    const items = Array.from({ length: 200 }, (_, at) => String(at));
    const m = mount(() => (
        <Feed
            label={text`Swipes`}
            items={items}
            title={(id) => text`Swipe ${id as Data}`}
            article={() => null}
            reveal={reveal()}
        />
    ));
    cleanups.push(m.dispose);
    flush();
    await Promise.resolve();
    const drawn = () => [...m.host.querySelectorAll('[role=article]')].map((each) => nameOf(each));
    expect(drawn()).not.toContain('Swipe 150');
    setReveal({ id: '150' });
    flush();
    await Promise.resolve();
    expect(drawn()).toContain('Swipe 150');
    expect(m.host.querySelector('[role=article][tabindex="0"]')?.textContent).toContain('Swipe 150');
});
