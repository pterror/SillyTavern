import { Errored, createSignal } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { text } from '@st/protocol/text';
import { Button } from '../src/button.tsx';
import { ChipsField } from '../src/chips-field.tsx';
import { ColorField } from '../src/color-field.tsx';
import { Help } from '../src/help.tsx';
import { LevelRange } from '../src/level-range.tsx';
import { NumberField } from '../src/number-field.tsx';
import { RangeField } from '../src/range-field.tsx';
import { Status } from '../src/status.tsx';
import { Switch as DrawSwitch } from '../src/switch.tsx';
import { SyntaxProvider, toElement } from '../src/host.ts';
import type { Syntaxes } from '../src/host.ts';
import type { Where } from '../src/api.ts';
import { Badge, Field, Select, Switch, TextField as KitTextField } from '../src/index.ts';
import { TextEditor } from '../src/text-editor.tsx';
import { TextField } from '../src/text-field.tsx';
import { deferred, mount, nameOf, press, settle, tipOf, type, view } from './mount.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

function mounted(...args: Parameters<typeof mount>) {
    const m = mount(...args);
    cleanups.push(m.dispose);
    return m;
}

test('Field names its control and shows the change running, then refused', async () => {
    const [on, setOn] = createSignal(false);
    const saving = deferred();
    const changed: boolean[] = [];
    const m = mounted(() =>
        toElement(
            view(Field, {
                label: text`Stream replies`,
                help: text`Show the reply as it is written.`,
                get children() {
                    return view(Switch, {
                        get value() {
                            return on();
                        },
                        onChange: (next) => {
                            changed.push(next);
                            return saving.promise.then(() => setOn(next));
                        },
                    });
                },
            }),
        ),
    );
    const control = m.host.querySelector('[role=switch]')!;
    expect(nameOf(control)).toBe('Stream replies');
    expect(control.getAttribute('aria-describedby')).toContain('help');
    press(control, 'Enter');
    await vi.waitFor(() => expect(changed).toEqual([true]));
    expect(control.getAttribute('aria-checked')).toBe('true');
    expect(m.host.querySelector('[data-kit=field]')?.getAttribute('aria-busy')).toBe('true');
    saving.reject(text`The server is away.`);
    await vi.waitFor(() => expect(m.host.querySelector('[data-part=error]')?.textContent).toBe('The server is away.'));
    expect(control.getAttribute('aria-checked')).toBe('false');
    expect(m.host.querySelector('[data-kit=field]')?.getAttribute('aria-busy')).toBe(null);
});

test('a control with neither a Field nor a label is refused', () => {
    let caught: unknown;
    mounted(() => (
        <Errored
            fallback={(error) => {
                caught = error();
                return null;
            }}
        >
            <DrawSwitch value={false} onChange={() => undefined} />
        </Errored>
    ));
    expect(caught).toBeInstanceOf(TypeError);
});

test('TextField sends what was typed when committed, and takes it back if refused', async () => {
    const m = mounted(() => (
        <TextField label={text`Name`} value="Ann" onChange={() => Promise.reject(new Error('no'))} />
    ));
    const field = m.host.querySelector('input')!;
    expect(nameOf(field)).toBe('Name');
    type(field, 'Bea');
    press(field, 'Enter');
    await vi.waitFor(() => expect(m.host.querySelector('[data-part=note]')?.textContent).toBe('Not saved.'));
    await vi.waitFor(() => expect(field.value).toBe('Ann'));
});

test('a search TextField sends each edit and clears', async () => {
    const [value, setValue] = createSignal('');
    const m = mounted(() => (
        <TextField label={text`Search`} kind="search" value={value()} onChange={(next) => void setValue(next)} />
    ));
    const field = m.host.querySelector('input')!;
    expect(field.type).toBe('search');
    type(field, 'cat');
    await vi.waitFor(() => expect(value()).toBe('cat'));
    const clear = [...m.host.querySelectorAll('button')].find((button) => nameOf(button) === 'Clear')!;
    press(clear, 'Enter');
    await vi.waitFor(() => expect(value()).toBe(''));
});

test('Enter confirms a search TextField and a NumberField, the number typed committed first', async () => {
    const confirmed: string[] = [];
    const [number, setNumber] = createSignal(1);
    const m = mounted(() => (
        <>
            <TextField
                label={text`Search`}
                kind="search"
                value=""
                onChange={() => undefined}
                onConfirm={() => void confirmed.push('search')}
            />
            <NumberField
                label={text`Number`}
                value={number()}
                min={1}
                max={10}
                onChange={(next) => void setNumber(next)}
                onConfirm={() => void confirmed.push(`number ${number()}`)}
            />
        </>
    ));
    const search = m.host.querySelector('input[type=search]')!;
    press(search, 'Enter');
    press(search, 'Enter', { shiftKey: true });
    await vi.waitFor(() => expect(confirmed).toEqual(['search']));
    const spin = m.host.querySelector('[role=spinbutton]')!;
    type(spin, '7');
    press(spin, 'Enter');
    await vi.waitFor(() => expect(confirmed).toEqual(['search', 'number 7']));
});

test('a secret TextField is masked and empties once what it sent is taken', async () => {
    const sentKeys: string[] = [];
    const m = mounted(() => (
        <TextField
            label={text`New key`}
            kind="secret"
            value=""
            onChange={(next) => {
                sentKeys.push(next);
                return Promise.resolve();
            }}
        />
    ));
    const field = m.host.querySelector('input')!;
    expect(field.type).toBe('password');
    type(field, 'sk-abc');
    press(field, 'Enter');
    await vi.waitFor(() => expect(sentKeys).toEqual(['sk-abc']));
    await vi.waitFor(() => expect(field.value).toBe(''));
});

test('in a Field, a control with a label of its own is named by it and described by the Field', () => {
    const m = mounted(() =>
        toElement(
            view(Field, {
                label: text`API key`,
                help: text`Sent with each request.`,
                get children() {
                    return [
                        view(Switch, { value: false, onChange: () => undefined }),
                        view(KitTextField, {
                            label: text`New key`,
                            kind: 'secret',
                            value: '',
                            onChange: () => undefined,
                        }),
                    ];
                },
            }),
        ),
    );
    expect(nameOf(m.host.querySelector('[role=switch]')!)).toBe('API key');
    const key = m.host.querySelector('input[type=password]')!;
    expect(nameOf(key)).toBe('New key');
    expect(key.getAttribute('aria-describedby')).toContain('help');
});

test('NumberField and RangeField step by keyboard', async () => {
    const numbers: number[] = [];
    const m = mounted(() => (
        <>
            <NumberField label={text`Seed`} value={4} min={0} max={10} onChange={(next) => void numbers.push(next)} />
            <RangeField
                label={text`Temperature`}
                value={0.5}
                min={0}
                max={2}
                step={0.1}
                onChange={(next) => void numbers.push(next)}
            />
        </>
    ));
    const [seed, entry] = [...m.host.querySelectorAll('[role=spinbutton]')];
    expect(nameOf(seed!)).toBe('Seed');
    press(seed!, 'ArrowUp');
    await vi.waitFor(() => expect(numbers).toEqual([5]));
    const thumb = m.host.querySelector('[role=slider]')!;
    expect(nameOf(thumb)).toBe('Temperature');
    expect(nameOf(entry!)).toBe('Temperature');
    press(entry!, 'ArrowUp');
    await vi.waitFor(() => expect(numbers.at(-1)).toBeCloseTo(0.6));
    press(thumb, 'ArrowUp');
    await vi.waitFor(() => expect(numbers.at(-1)).toBeCloseTo(0.7));
});

test('RangeField previews each value its slider moves through, then sends the last as it is let go', async () => {
    const previews: (number | null)[] = [];
    const sent: number[] = [];
    const m = mounted(() => (
        <RangeField
            label={text`Size`}
            value={4}
            min={1}
            max={20}
            step={1}
            onPreview={(value) => void previews.push(value)}
            onChange={(next) => void sent.push(next)}
        />
    ));
    const thumb = m.host.querySelector('[role=slider]')!;
    press(thumb, 'ArrowUp');
    await vi.waitFor(() => expect(sent).toEqual([5]));
    expect(previews).toEqual([5, null]);
});

test('RangeField keeps quick presses when the value it was given catches up with an earlier one', async () => {
    const [value, setValue] = createSignal(0.5);
    const sent: { next: number; saved: ReturnType<typeof deferred> }[] = [];
    const m = mounted(() => (
        <RangeField
            label={text`Talkativeness`}
            value={value()}
            min={0}
            max={1}
            step={0.05}
            onChange={(next) => {
                const saved = deferred();
                sent.push({ next, saved });
                return saved.promise.then(() => setValue(next));
            }}
        />
    ));
    const thumb = m.host.querySelector('[role=slider]')!;
    press(thumb, 'ArrowRight');
    press(thumb, 'ArrowRight');
    press(thumb, 'ArrowRight');
    await vi.waitFor(() => expect(sent).toHaveLength(3));
    sent[0]!.saved.resolve();
    await settle();
    expect(thumb.getAttribute('aria-valuenow')).toBe('0.65');
    press(thumb, 'ArrowRight');
    await vi.waitFor(() => expect(sent).toHaveLength(4));
    expect(sent.map((each) => each.next)).toEqual([0.55, 0.6, 0.65, 0.7]);
    for (const each of sent) each.saved.resolve();
    await settle();
    expect(thumb.getAttribute('aria-valuenow')).toBe('0.7');
});

test('LevelRange names its thumbs broadest and narrowest, tells each one’s stop, and sends the stops a thumb is moved to', async () => {
    const sent: (readonly [string, string])[] = [];
    const m = mounted(() => (
        <LevelRange
            label={text`Applies from`}
            stops={[
                { id: 'user', label: text`You` },
                { id: 'character', label: text`Character` },
                { id: 'chat', label: text`Chat` },
            ]}
            value={['user', 'chat']}
            onChange={(next) => void sent.push(next)}
        />
    ));
    const thumbs = [...m.host.querySelectorAll('[role=slider]')];
    expect(thumbs.map(nameOf)).toEqual(['Broadest level', 'Narrowest level']);
    expect(thumbs.map((thumb) => thumb.getAttribute('aria-valuetext'))).toEqual(['You', 'Chat']);
    press(thumbs[0]!, 'ArrowRight');
    await vi.waitFor(() => expect(sent).toEqual([['character', 'chat']]));
});

test('Select chooses by keyboard and shows the chosen option’s help', async () => {
    const [value, setValue] = createSignal('a');
    const m = mounted(() =>
        toElement(
            view(Field, {
                label: text`Fruit`,
                get children() {
                    return view(Select, {
                        get value() {
                            return value();
                        },
                        options: [
                            { value: 'a', label: text`Apple`, help: text`Crisp.` },
                            { value: 'b', label: text`Banana`, help: text`Soft.` },
                        ],
                        onChange: (next) => {
                            setValue(next);
                        },
                    });
                },
            }),
        ),
    );
    const trigger = m.host.querySelector('[role=combobox]')!;
    expect(nameOf(trigger)).toBe('Fruit');
    expect(m.host.querySelector('[data-part=chosen-help]')?.textContent).toBe('Crisp.');
    press(trigger, 'ArrowDown');
    press(trigger, 'ArrowDown');
    press(trigger, 'Enter');
    await vi.waitFor(() => expect(value()).toBe('b'));
    expect(trigger.textContent).toContain('Banana');
    expect(m.host.querySelector('[data-part=chosen-help]')?.textContent).toBe('Soft.');
});

test('Select draws an option’s sample in the list, hidden from its name', () => {
    const m = mounted(() =>
        toElement(
            view(Select, {
                label: text`Motion`,
                value: 'a',
                // Made as they are read, as app JSX makes them.
                get options() {
                    return [
                        { value: 'a', label: text`Shimmer`, sample: view(Badge, { text: text`~` }) },
                        { value: 'b', label: text`Still` },
                    ];
                },
                onChange: () => {},
            }),
        ),
    );
    press(m.host.querySelector('[role=combobox]')!, 'ArrowDown');
    const [shimmer, still] = [...document.querySelectorAll('[role=option]')];
    const sample = shimmer!.querySelector('[data-part=option-sample]')!;
    expect(sample.getAttribute('aria-hidden')).toBe('true');
    expect(sample.textContent).toBe('~');
    expect(nameOf(shimmer!)).toBe('Shimmer');
    expect(still!.querySelector('[data-part=option-sample]')).toBe(null);
});

test('ChipsField adds what is typed, split at commas', async () => {
    const changed: (readonly string[])[] = [];
    const m = mounted(() => (
        <ChipsField label={text`Keys`} value={['moon']} onChange={(next) => void changed.push(next)} />
    ));
    expect(nameOf(m.host.querySelector('[role=listbox]')!)).toBe('Keys');
    const field = m.host.querySelector('input')!;
    type(field, 'sun, star,moon');
    press(field, 'Enter');
    await vi.waitFor(() => expect(changed).toEqual([['moon', 'sun', 'star']]));
});

test('ColorField refuses what isn’t a color, and offers sliders for one it can take apart', async () => {
    const m = mounted(() => <ColorField label={text`Accent`} value="#ff8800" onChange={() => undefined} />);
    expect(m.host.querySelector('[data-part=swatch]')).not.toBeNull();
    const field = m.host.querySelector('input')!;
    type(field, 'not a color');
    press(field, 'Enter');
    await vi.waitFor(() => expect(m.host.querySelector('[data-part=note]')?.textContent).toBe('Not a color.'));
    const adjust = [...m.host.querySelectorAll('button')].find((button) => nameOf(button) === 'Adjust');
    expect(adjust).toBeDefined();
});

test('TextEditor shows JSON that doesn’t parse and doesn’t send it', async () => {
    const sent: string[] = [];
    const m = mounted(() => (
        <TextEditor label={text`Extra body`} syntax="json" value="{bad" onChange={(next) => void sent.push(next)} />
    ));
    expect(nameOf(m.host.querySelector('[role=textbox]')!)).toBe('Extra body');
    expect(m.host.querySelector('[data-part=note]')?.textContent).toBe('Not valid JSON.');
    expect(m.host.querySelector('[role=textbox]')?.getAttribute('aria-invalid')).toBe('true');
    expect(sent).toEqual([]);
});

test('TextEditor takes its syntax’s check from the SyntaxProvider', () => {
    const none = {};
    const syntaxes: Syntaxes = {
        prompt: none,
        json: { validate: () => text`Never shown.` },
        css: { validate: (typed) => (typed.includes('{') ? null : text`Not a rule.`) },
        yaml: none,
        grammar: none,
        tokens: none,
    };
    const m = mounted(() => (
        <SyntaxProvider value={syntaxes}>
            <TextEditor label={text`Custom CSS`} syntax="css" value="color: red" onChange={() => undefined} />
            <TextEditor label={text`Extra body`} syntax="json" value="{bad" onChange={() => undefined} />
        </SyntaxProvider>
    ));
    const notes = [...m.host.querySelectorAll('[data-part=note]')].map((note) => note.textContent);
    expect(notes).toEqual(['Not a rule.', 'Not valid JSON.']);
});

test('a Button that deletes or removes is drawn in the danger tone by its label alone', () => {
    const name = text`Ada`;
    const m = mounted(() => (
        <>
            <Button label={text`Delete`} />
            <Button label={text`Delete Permanently…`} tone="primary" />
            <Button label={text`Remove ${name}`} icon="close" iconOnly />
            <Button label={text`Deleted`} />
            <Button label={text`Restore`} />
            <Button label={text`Replace`} tone="danger" />
        </>
    ));
    const tones = [...m.host.querySelectorAll('[data-tone]')].map((button) => button.getAttribute('data-tone'));
    expect(tones).toEqual(['danger', 'danger', 'danger', 'normal', 'normal', 'danger']);
});

test('Button is busy while its press runs, ignores presses meanwhile, and shows a refusal', async () => {
    const running = deferred();
    let presses = 0;
    const m = mounted(() => (
        <Button
            label={text`Delete preset`}
            icon="delete"
            iconOnly
            onPress={() => {
                presses += 1;
                return running.promise;
            }}
        />
    ));
    const button = m.host.querySelector('button')!;
    expect(nameOf(button)).toBe('Delete preset');
    // Its name is drawn while it is pointed at, by the one element the page has for that, and not otherwise.
    expect(tipOf(button)).toBe('Delete preset');
    expect(document.querySelectorAll('[data-kit=tooltip]')).toHaveLength(1);
    expect(document.querySelector<HTMLElement>('[data-kit=tooltip]')!.hidden).toBe(true);
    expect(m.host.querySelector('[data-kit=tooltip]')).toBeNull();
    press(button, 'Enter');
    press(button, 'Enter');
    expect(presses).toBe(1);
    expect(m.host.querySelector('[data-kit=button]')?.getAttribute('aria-busy')).toBe('true');
    running.reject(text`It is in use.`);
    await settle();
    await vi.waitFor(() => expect(m.host.querySelector('[data-part=note]')?.textContent).toBe('It is in use.'));
});

test('a command Button draws the command and runs it', async () => {
    const run = vi.fn();
    const m = mounted(() => <Button command="chat.new" />, { 'chat.new': { label: text`New chat`, icon: 'add', run } });
    const button = m.host.querySelector('button')!;
    expect(nameOf(button)).toBe('New chat');
    expect(m.host.querySelector('[data-command=chat\\.new] kbd')?.textContent).toBe('Ctrl+K');
    press(button, 'Enter');
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
});

test('Status announces errors at once and the rest politely', () => {
    const m = mounted(() => (
        <>
            <Status tone="error" text={text`Couldn’t connect.`} />
            <Status tone="ok" text={text`Connected.`} />
        </>
    ));
    const [error, ok] = [...m.host.querySelectorAll('[data-kit=status]')];
    expect(error?.getAttribute('role')).toBe('alert');
    expect(ok?.getAttribute('role')).toBe('status');
});

test('a Status that expires waits for focus to leave it', () => {
    vi.useFakeTimers();
    try {
        const onExpire = vi.fn();
        const m = mounted(() => (
            <Status
                tone="info"
                text={text`Deleted.`}
                action={{ label: text`Undo`, onPress: () => {} }}
                onExpire={onExpire}
            />
        ));
        const undo = m.host.querySelector<HTMLElement>('[role=button], button')!;
        undo.focus();
        vi.advanceTimersByTime(60_000);
        expect(onExpire).not.toHaveBeenCalled();
        undo.blur();
        vi.advanceTimersByTime(30_000);
        expect(onExpire).toHaveBeenCalledTimes(1);
    } finally {
        vi.useRealTimers();
    }
});

test('Help opens a popup by keyboard with its text, which Escape closes, and describes by its id while closed', async () => {
    const m = mounted(() => (
        <Help id="seed-help" about={text`Seed`} text={text`The same seed gives the same reply.`} />
    ));
    const button = m.host.querySelector('[role=button], button')!;
    expect(nameOf(button)).toBe('Help: Seed');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    const popup = m.host.querySelector('#seed-help')!;
    expect(popup.getAttribute('role')).toBe('dialog');
    expect(popup.textContent).toBe('The same seed gives the same reply.');
    press(button, 'Enter');
    await vi.waitFor(() => expect(button.getAttribute('aria-expanded')).toBe('true'));
    expect(nameOf(popup)).toBe('Help: Seed');
    await vi.waitFor(() => expect(document.activeElement).toBe(popup));
    press(popup, 'Escape');
    await vi.waitFor(() => expect(button.getAttribute('aria-expanded')).toBe('false'));
    await vi.waitFor(() => expect(document.activeElement).toBe(button));
});

test('a Button with onOpen opens here on a press, and in a new tab on a middle click or a click with Ctrl or Shift', async () => {
    const opened: Where[] = [];
    const m = mounted(() => (
        <Button
            label={text`Help`}
            onOpen={(where) => {
                opened.push(where);
            }}
        />
    ));
    const button = m.host.querySelector('button')!;
    // A pointer's whole click: down, up, then the click or the middle button's auxclick.
    const click = (init: MouseEventInit) => {
        for (const type of ['pointerdown', 'pointerup'])
            button.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, ...init }));
        button.dispatchEvent(new MouseEvent(init.button === 1 ? 'auxclick' : 'click', { bubbles: true, ...init }));
    };
    press(button, 'Enter');
    click({ button: 0 });
    click({ button: 0, ctrlKey: true });
    click({ button: 0, shiftKey: true });
    click({ button: 1 });
    await vi.waitFor(() => expect(opened).toEqual(['here', 'here', 'newTab', 'newTab', 'newTab']));
});

// The select-only combobox of the WAI-ARIA APG, its options grouped as a listbox's:
// https://www.w3.org/WAI/ARIA/apg/patterns/combobox/examples/combobox-select-only/
test('Select lists its options under their groups, opens on the chosen one and finds one by typing', async () => {
    const [value, setValue] = createSignal('claude');
    const m = mounted(() =>
        toElement(
            view(Select, {
                label: text`Service`,
                get value() {
                    return value();
                },
                options: [
                    { value: 'openai', label: text`OpenAI`, group: text`Chat Completion` },
                    { value: 'claude', label: text`Claude`, group: text`Chat Completion` },
                    { value: 'ollama', label: text`Ollama`, group: text`Text Completion` },
                    { value: 'vllm', label: text`vLLM`, group: text`Text Completion` },
                    { value: 'novel', label: text`NovelAI`, group: text`Other` },
                ],
                onChange: (next) => {
                    setValue(next);
                },
            }),
        ),
    );
    const trigger = m.host.querySelector<HTMLElement>('[role=combobox]')!;
    const listbox = document.getElementById(trigger.getAttribute('aria-controls')!)!;
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.textContent).toBe('Claude');
    press(trigger, 'ArrowDown', { altKey: true });
    await vi.waitFor(() => expect(trigger.getAttribute('aria-expanded')).toBe('true'));
    const groups = [...listbox.querySelectorAll(':scope > [role=group]')];
    expect(groups.map(nameOf)).toEqual(['Chat Completion', 'Text Completion', 'Other']);
    expect(groups.map((group) => [...group.querySelectorAll('[role=option]')].map((o) => o.textContent))).toEqual([
        ['OpenAI', 'Claude'],
        ['Ollama', 'vLLM'],
        ['NovelAI'],
    ]);
    const active = () => document.getElementById(trigger.getAttribute('aria-activedescendant') ?? '');
    expect(active()?.textContent).toBe('Claude');
    press(trigger, 'ArrowDown');
    await vi.waitFor(() => expect(active()?.textContent).toBe('Ollama'));
    press(trigger, 'Escape');
    await vi.waitFor(() => expect(trigger.getAttribute('aria-expanded')).toBe('false'));
    expect(value()).toBe('claude');
    press(trigger, 'v');
    await vi.waitFor(() => expect(active()?.textContent).toBe('vLLM'));
    press(trigger, 'Enter');
    await vi.waitFor(() => expect(value()).toBe('vllm'));
    expect(trigger.textContent).toBe('vLLM');
});
