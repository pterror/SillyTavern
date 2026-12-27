import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createSignal, flush } from 'solid-js';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import { Button } from '../src/button.tsx';
import { Feed } from '../src/feed.tsx';
import { component } from '../src/view.ts';
import { grouping, stretchIn } from '../src/whole-feed.tsx';
import { mount, nameOf, press, settle } from './mount.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const ButtonView = component(Button);
const ids = (count: number, from = 0) => Array.from({ length: count }, (_, at) => String(from + at));
const articlesIn = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('[role=article]')];
const whole = (host: HTMLElement) =>
    vi.waitFor(() => expect(host.querySelector('[role=feed]')?.getAttribute('aria-busy')).toBe('false'));

test('the drawn stretch is found again where the list grew or shrank at either end', () => {
    const before = ['c', 'd', 'e', 'f'];
    expect(stretchIn(before, ['a', 'b', 'c', 'd', 'e', 'f'], 1, 4)).toEqual([3, 6]);
    expect(stretchIn(before, ['c', 'd', 'e', 'f', 'g'], 1, 4)).toEqual([1, 4]);
    expect(stretchIn(before, ['c', 'd', 'e'], 1, 4)).toEqual([1, 3]);
    expect(stretchIn(before, ['d', 'e', 'f'], 0, 4)).toEqual([0, 3]);
    expect(stretchIn(before, ['c', 'x', 'e', 'y', 'f'], 1, 4)).toEqual([2, 5]);
    expect(stretchIn(before, ['f', 'e', 'd', 'c'], 1, 3)).toEqual([1, 3]);
    expect(stretchIn(before, ['x', 'y'], 0, 4)).toBeNull();
    expect(stretchIn(before, ['c', 'd'], 2, 2)).toBeNull();
});

test('articles keep their group as others come and go, and a group that is the same is the same object', () => {
    const groups = grouping();
    const first = groups.next(ids(40));
    expect(first.map((group) => group.ids.length)).toEqual([40]);
    // Older ones fill a group of their own from the nearest; a newer one starts one once the last is full.
    const grown = groups.grown(ids(40, 100), ['new']);
    expect(grown.map((group) => group.ids.length)).toEqual([8, 32, 40, 1]);
    expect(grown[0]!.ids[0]).toBe('100');
    expect(grown[3]!.ids).toEqual(['new']);
    expect(grown[2]).toBe(first[0]);

    const all = grown.flatMap((group) => group.ids);
    const without = groups.next(all.filter((id) => id !== '110'));
    expect(without.map((group) => group.key)).toEqual(grown.map((group) => group.key));
    expect(without[0]).toBe(grown[0]);
    expect(without[1]!.ids).not.toContain('110');
    expect(without[2]).toBe(grown[2]);

    // One put among others joins the group of the one before it; one moved far is drawn anew in a group there.
    const among = groups.next(all.flatMap((id) => (id === '105' ? [id, 'between'] : [id])));
    expect(among[0]!.ids).toContain('between');
    expect(among[0]!.key).toBe(grown[0]!.key);
    const moved = groups.next([...all.filter((id) => id !== '100'), '100']);
    expect(moved.at(-1)!.ids.at(-1)).toBe('100');
    expect(moved.flatMap((group) => group.ids)).toEqual([...all.filter((id) => id !== '100'), '100']);
    expect(new Set(moved.map((group) => group.key)).size).toBe(moved.length);
});

test('a whole feed draws every article, named by its title, and none leaves the document', async () => {
    const all = ids(300);
    const m = mount(() => (
        <Feed
            label={text`Messages`}
            items={all}
            title={(id) => text`Message ${id as Data}`}
            article={(id) => ButtonView({ label: text`Copy ${id as Data}` })}
            whole
        />
    ));
    cleanups.push(m.dispose);
    const feed = m.host.querySelector('[role=feed]')!;
    expect(feed.getAttribute('aria-label')).toBe('Messages');
    expect(feed.getAttribute('aria-busy')).toBe('true');
    // Not followed: the first ones first.
    expect(nameOf(articlesIn(m.host)[0]!)).toBe('Message 0');
    await whole(m.host);
    const articles = articlesIn(m.host);
    expect(articles.map((each) => nameOf(each))).toEqual(all.map((id) => `Message ${id}`));
    expect(articles.map((each) => each.getAttribute('aria-posinset'))).toEqual(all.map((_, at) => String(at + 1)));
    expect(articles[299]!.querySelector('button')?.textContent).toContain('Copy 299');
    expect(articles.filter((each) => each.tabIndex === 0)).toEqual([articles[0]]);
});

test('a whole feed that follows its end draws the last articles first, and those that come above them after', async () => {
    const [items, setItems] = createSignal(ids(100, 100));
    const m = mount(() => (
        <Feed
            label={text`Chat`}
            items={items()}
            title={(id) => text`${id as Data}`}
            article={() => null}
            whole
            follows
        />
    ));
    cleanups.push(m.dispose);
    const names = () => articlesIn(m.host).map((each) => nameOf(each));
    expect(names().at(-1)).toBe('199');
    expect(names()).not.toContain('100');
    await whole(m.host);
    expect(names()).toEqual(ids(100, 100));
    const drawn = articlesIn(m.host);

    // Older ones come: those drawn stay as they are, the older ones follow in order.
    setItems(ids(200));
    flush();
    expect(articlesIn(m.host)).toEqual(drawn);
    await whole(m.host);
    expect(names()).toEqual(ids(200));
    expect(articlesIn(m.host).slice(100)).toEqual(drawn);
    expect(drawn[0]!.getAttribute('aria-posinset')).toBe('101');

    // One more at the end is drawn at once; one taken out goes alone.
    setItems([...ids(200), 'new']);
    flush();
    expect(names().at(-1)).toBe('new');
    setItems(ids(200).filter((id) => id !== '150'));
    flush();
    expect(names()).toEqual(ids(200).filter((id) => id !== '150'));
    expect(articlesIn(m.host)[150]).toBe(drawn[51]);
    expect(drawn[51]!.getAttribute('aria-posinset')).toBe('151');
});

test('a whole feed reveals an article once it is drawn, and tells which one focus is in', async () => {
    const [reveal, setReveal] = createSignal<{ id: string } | null>(null);
    const heard: (string | null)[] = [];
    const shown: string[] = [];
    const m = mount(() => (
        <Feed
            label={text`Chat`}
            items={ids(120)}
            title={(id) => text`${id as Data}`}
            article={(id) => ButtonView({ label: text`Copy ${id as Data}` })}
            reveal={reveal()}
            onFocused={(id) => heard.push(id)}
            whole
            follows
        />
    ));
    cleanups.push(m.dispose);
    // No layout here: an article is said to be below the view.
    const box = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: HTMLElement,
    ) {
        const top = this.getAttribute('role') === 'article' ? 500 : 0;
        return new DOMRect(0, top, 100, 100);
    });
    const real = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
        shown.push(nameOf(this));
    };
    cleanups.push(() => {
        box.mockRestore();
        if (real) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', real);
    });
    setReveal({ id: '3' });
    flush();
    expect(shown).toEqual([]);
    await whole(m.host);
    expect(shown).toEqual(['3']);

    const articles = articlesIn(m.host);
    articles[5]!.querySelector('button')!.focus();
    expect(heard).toEqual(['5']);
    expect(articles.filter((each) => each.tabIndex === 0)).toEqual([articles[5]]);
    articles[5]!
        .querySelector('button')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(articles[6]);
    expect(heard.at(-1)).toBe('6');
});

test('a whole feed gives its articles the attributes custom CSS knows them by', async () => {
    const [last, setLast] = createSignal('b');
    const m = mount(() => (
        <Feed
            label={text`Chat`}
            items={['a', 'b']}
            title={(id) => text`${id as Data}`}
            article={() => null}
            cssAttributes={(id) => ({ class: id === last() ? 'mes last_mes' : 'mes' })}
            whole
        />
    ));
    cleanups.push(m.dispose);
    await whole(m.host);
    expect(articlesIn(m.host).map((each) => each.className)).toEqual(['mes', 'mes last_mes']);
    setLast('a');
    flush();
    expect(articlesIn(m.host).map((each) => each.className)).toEqual(['mes last_mes', 'mes']);
});

test('the buttons of an article are widgets only while it is in reach, and a press does the same either way', async () => {
    const pressed: string[] = [];
    const m = mount(() => (
        <Feed
            label={text`Chat`}
            items={ids(3)}
            title={(id) => text`${id as Data}`}
            article={(id) => ButtonView({ label: text`Copy ${id as Data}`, onPress: () => void pressed.push(id) })}
            whole
            follows
        />
    ));
    cleanups.push(m.dispose);
    await whole(m.host);
    const buttons = () => [...m.host.querySelectorAll('button')];
    // The last article of a feed that follows its end is in reach; interact gives its widgets an id.
    expect(buttons().map((button) => button.id !== '')).toEqual([false, false, true]);
    expect(buttons().map((button) => button.getAttribute('aria-label'))).toEqual(['Copy 0', 'Copy 1', 'Copy 2']);
    // The same elements either way, so that coming into reach changes no layout.
    const drawn = (button: Element) => ({
        attributes: Object.fromEntries(
            [...button.attributes]
                .filter(({ name }) => name !== 'id' && name !== 'aria-label')
                .map(({ name, value }) => [name, value]),
        ),
        inside: [...button.querySelectorAll('*')].map((each) => each.getAttribute('data-part')),
        holder: (button.firstElementChild as HTMLElement).style.display,
        after: button.nextElementSibling?.getAttribute('role'),
    });
    const resting = buttons()[0]!;
    expect(drawn(resting)).toEqual(drawn(buttons()[2]!));
    expect(drawn(resting).holder).toBe('contents');
    resting.click();
    expect(pressed).toEqual(['0']);

    // A finger is on an article only as it presses, and focus may come from a press: neither changes the buttons.
    const over = (element: Element, pointerType: string) =>
        element.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType }));
    over(buttons()[1]!, 'touch');
    buttons()[1]!.focus();
    await settle();
    expect(buttons()[1]!.id).toBe('');
    // A mouse over an article brings it into reach, focus going on to the button in the place of the one it was on.
    over(buttons()[1]!, 'mouse');
    await settle();
    expect(buttons()[1]!.id).not.toBe('');
    expect(document.activeElement).toBe(buttons()[1]);
    press(buttons()[1]!, 'Enter');
    await vi.waitFor(() => expect(pressed).toEqual(['0', '1']));
});
