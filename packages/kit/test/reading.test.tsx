import { createSignal, flush } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import { voice } from '@st/protocol/voice';
import type { Voice } from '@st/protocol/voice';
import type { TextMark } from '../src/api.ts';
import { Collection } from '../src/collection.tsx';
import { focusable } from '../src/focus.ts';
import { Scroll, Section, Split } from '../src/layout.tsx';
import { useTextMatch } from '../src/search.ts';
import { Shortcut } from '../src/shortcut.tsx';
import { TextField } from '../src/text-field.tsx';
import { UserText, markdown } from '../src/user-text.tsx';
import { mount, nameOf, press } from './mount.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

function mounted(...args: Parameters<typeof mount>) {
    const m = mount(...args);
    cleanups.push(m.dispose);
    return m;
}

test('a focusable handle focuses the TextField or Section given it, while it is drawn', () => {
    const search = focusable();
    const results = focusable();
    const m = mounted(() => (
        <>
            <TextField label={text`Search all help`} kind="search" value="" focus={search} onChange={() => undefined} />
            <Section title={text`Hotkeys`} focus={results}>
                {text`Keys.`}
            </Section>
        </>
    ));
    search.focus();
    expect(document.activeElement).toBe(m.host.querySelector('input'));
    results.focus();
    expect(document.activeElement?.textContent).toBe('Hotkeys');
});

test('Scroll goes back to its top when resetOn changes', async () => {
    const [topic, setTopic] = createSignal('overview');
    const m = mounted(() => <Scroll resetOn={topic()}>{text`Long.`}</Scroll>);
    const region = m.host.querySelector<HTMLElement>('[data-kit=scroll]')!;
    region.scrollTop = 40;
    setTopic('hotkeys');
    await vi.waitFor(() => expect(region.scrollTop).toBe(0));
});

test('Split shows the pane narrow names, with a back action labeled backLabel', () => {
    const [narrow, setNarrow] = createSignal<'list' | 'detail'>('detail');
    const m = mounted(() => (
        <Split
            list={text`Topics`}
            detail={text`Overview`}
            narrow={narrow()}
            backLabel={text`Help topics`}
            onBack={() => {
                setNarrow('list');
            }}
        />
    ));
    const split = m.host.querySelector('[data-kit=split]')!;
    expect(split.getAttribute('data-showing')).toBe('detail');
    const back = [...m.host.querySelectorAll('button')].find((button) => nameOf(button) === 'Help topics')!;
    press(back, 'Enter');
    expect(split.getAttribute('data-showing')).toBe('list');
});

test('Collection draws titles and meta, shows the selected item, and tells a choice', async () => {
    const chosen: string[] = [];
    const m = mounted(() => (
        <Collection
            label={text`Help topics`}
            items={['overview', 'hotkeys']}
            item={(id) => (id === 'overview' ? { title: text`Overview` } : { title: text`Hotkeys`, meta: text`${3}` })}
            selected="overview"
            onSelect={(id) => chosen.push(id)}
        />
    ));
    const list = m.host.querySelector('[role=listbox]')!;
    expect(nameOf(list)).toBe('Help topics');
    const options = [...m.host.querySelectorAll('[role=option]')];
    expect(options.map((option) => option.textContent)).toEqual(['Overview', 'Hotkeys3']);
    expect(options[0]!.getAttribute('aria-selected')).toBe('true');
    press(list, 'End');
    press(list, ' ', { code: 'Space' });
    await vi.waitFor(() => expect(chosen).toEqual(['hotkeys']));
});

test('UserText draws markdown by the root’s reader, its holes escaped; without one, the source', () => {
    const shown: string[] = [];
    const word = text`bold`;
    const m = mounted(
        () => (
            <>
                <UserText source={markdown`**${word}** and ${'*not*' as Data}`} />
                <UserText source={'_mine_' as Data} />
            </>
        ),
        {},
        { userText: () => ({ show: (source) => shown.push(source), pressed: () => null, stop: () => undefined }) },
    );
    expect(shown).toEqual(['**bold** and \\*not\\*', '_mine_']);
    m.translate({ bold: 'gras' });
    expect(shown.at(-1)).toBe('**gras** and \\*not\\*');
    const code = mounted(() => <UserText source={markdown`\`${text`a*b`}\` and *${text`a*b`}*`} />);
    expect(code.host.textContent).toBe('`a*b` and *a\\*b*');
    const plain = mounted(() => <UserText source={markdown`# ${text`Title`}`} />);
    expect(plain.host.textContent).toBe('# Title');
});

test('useTextMatch finds a query in texts as the locale words them; Shortcut draws each binding’s keys', () => {
    let match: ReturnType<typeof useTextMatch> | undefined;
    const m = mounted(() => {
        match = useTextMatch();
        return (
            <Shortcut
                bindings={[
                    ['Ctrl', 'K'],
                    ['Alt', 'Up'],
                ]}
            />
        );
    });
    expect(match!('  HOT ', text`Hotkeys`)).toBe(true);
    expect(match!('', text`Hotkeys`)).toBe(true);
    expect(match!('format', text`Hotkeys`, 'Ctrl+K' as Data)).toBe(false);
    m.translate({ Hotkeys: 'Raccourcis' });
    expect(match!('racc', text`Hotkeys`)).toBe(true);
    expect([...m.host.querySelectorAll('[data-part=binding]')].map((each) => each.textContent)).toEqual([
        'CtrlK',
        'AltUp',
    ]);
});

test('UserText reads in its voice with its marks: new marks reuse the reader, a new voice makes another', () => {
    const made: { voice: Voice | undefined; shown: [string, readonly TextMark[]][]; stopped: boolean }[] = [];
    const [said, setSaid] = createSignal<Voice>(voice({ name: 'Ivy' }));
    const [marks, setMarks] = createSignal<readonly TextMark[]>([{ from: 0, to: 2 }]);
    mounted(
        () => <UserText source={'hello' as Data} voice={said()} marks={marks()} />,
        {},
        {
            userText: (_host, given) => {
                const reader = { voice: given, shown: [] as [string, readonly TextMark[]][], stopped: false };
                made.push(reader);
                return {
                    show: (source, at) => reader.shown.push([source, at]),
                    pressed: () => null,
                    stop: () => (reader.stopped = true),
                };
            },
        },
    );
    expect(made.map((each) => [each.voice, each.shown])).toEqual([
        [{ name: 'Ivy' }, [['hello', [{ from: 0, to: 2 }]]]],
    ]);
    setMarks([]);
    flush();
    expect(made).toHaveLength(1);
    expect(made[0]!.shown.at(-1)).toEqual(['hello', []]);
    setSaid(voice({ name: 'Sera' }));
    flush();
    expect(made.map((each) => [each.voice, each.stopped])).toEqual([
        [{ name: 'Ivy' }, true],
        [{ name: 'Sera' }, false],
    ]);
    expect(made[1]!.shown).toEqual([['hello', []]]);
});

test('UserText tells a press on its text with the offset the root’s reader finds, and none where the reader takes the click', () => {
    const pressed: number[] = [];
    const m = mounted(
        () => <UserText source={'hello world' as Data} onPress={(at) => pressed.push(at)} />,
        {},
        {
            userText: (host) => ({
                show: (source) => host.replaceChildren(source),
                pressed: (event) => (event.detail === 2 ? null : 6),
                stop: () => undefined,
            }),
        },
    );
    const drawn = m.host.querySelector('[data-kit=user-text]')!;
    drawn.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    drawn.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
    expect(pressed).toEqual([6]);
});
