import { createSignal } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { Picker } from '../src/picker.tsx';
import type { PickerOption } from '../src/picker.tsx';
import { deferred, mount, nameOf, press, reach, type } from './mount.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

const named = (name: string): Text => text`${name as Data}`;
const options = (count: number): PickerOption[] =>
    Array.from({ length: count }, (_, at) => ({ id: `m${at}`, label: named(`Model ${at}`) }));

function picker(source: Parameters<typeof Picker>[0]['options']) {
    const [value, setValue] = createSignal<string | null>(null);
    const m = mount(() => (
        <Picker
            label={text`Model`}
            options={source}
            value={value()}
            onChange={(next) => {
                setValue(next);
            }}
        />
    ));
    cleanups.push(m.dispose);
    return { ...m, value, field: () => m.host.querySelector('[role=combobox]')! };
}

const drawnOptions = (host: Element) => host.querySelectorAll('[role=option]').length;

const click = (element: Element) => {
    if (element.matches('input, [role=combobox]')) (element as HTMLElement).focus();
    for (const phase of ['pointerdown', 'pointerup'])
        element.dispatchEvent(
            new PointerEvent(phase, { bubbles: true, composed: true, cancelable: true, button: 0, pointerId: 1 }),
        );
};

test('Picker searches what is typed and chooses by keyboard', async () => {
    const p = picker(options(30));
    expect(nameOf(p.field())).toBe('Model');
    type(p.field(), 'Model 17');
    await vi.waitFor(() => expect(p.host.querySelector('[role=option]')?.textContent).toBe('Model 17'));
    press(p.field(), 'ArrowDown');
    press(p.field(), 'Enter');
    await vi.waitFor(() => expect(p.value()).toBe('m17'));
});

test('a click on the field shows the options, and another one leaves them', async () => {
    const p = picker(options(10));
    const isOpen = () => p.field().getAttribute('aria-expanded') === 'true';
    expect(isOpen()).toBe(false);
    click(p.field());
    await vi.waitFor(() => expect(isOpen()).toBe(true));
    click(p.field());
    await Promise.resolve();
    expect(isOpen()).toBe(true);
    click(p.host.querySelectorAll('[role=option]')[3]!);
    await vi.waitFor(() => expect(p.value()).toBe('m3'));
    expect(isOpen()).toBe(false);
});

test('a Picker with 10 000 options draws a window of them, as one with 10 draws all', async () => {
    const small = picker(options(10));
    press(small.field(), 'ArrowDown');
    await vi.waitFor(() => expect(drawnOptions(small.host)).toBe(10));
    const started = performance.now();
    const large = picker(options(10_000));
    press(large.field(), 'ArrowDown');
    await vi.waitFor(() => expect(drawnOptions(large.host)).toBeGreaterThan(0));
    expect(drawnOptions(large.host)).toBeLessThan(100);
    type(large.field(), 'Model 9876');
    await vi.waitFor(() => expect(large.host.querySelector('[role=option]')?.textContent).toBe('Model 9876'));
    expect(drawnOptions(large.host)).toBeLessThan(100);
    expect(performance.now() - started).toBeLessThan(2000);
});

test('a Picker loading its options shows it, and a failure offers a retry', async () => {
    const first = deferred();
    let loads = 0;
    const p = picker(() => {
        loads += 1;
        return loads === 1 ? first.promise.then(() => options(3)) : Promise.resolve(options(3));
    });
    await vi.waitFor(() =>
        expect(p.host.querySelector('[data-kit=status][data-tone=busy]')?.textContent).toBe('Loading…'),
    );
    first.reject(text`The model list is unavailable.`);
    await vi.waitFor(() =>
        expect(p.host.querySelector('[data-kit=status][data-tone=error]')?.textContent).toContain(
            'The model list is unavailable.',
        ),
    );
    const retry = [...p.host.querySelectorAll('button')].find((button) => nameOf(button) === 'Try again')!;
    press(retry, 'Enter');
    await vi.waitFor(() => expect(p.host.querySelector('[data-kit=status]')).toBeNull());
    expect(loads).toBe(2);
});

test('a multiple Picker shows the chosen as chips, each removable', async () => {
    const [value, setValue] = createSignal<readonly string[]>(['m1']);
    const m = mount(() => (
        <Picker
            label={text`Models`}
            multiple
            options={options(5)}
            value={value()}
            onChange={(next) => {
                setValue(next);
            }}
        />
    ));
    cleanups.push(m.dispose);
    expect(m.host.querySelector('[data-part=chip]')?.textContent).toContain('Model 1');
    const field = m.host.querySelector('[role=combobox]')!;
    type(field, 'Model 3');
    press(field, 'ArrowDown');
    press(field, 'Enter');
    await vi.waitFor(() => expect(value()).toEqual(['m1', 'm3']));
    const remove = [...m.host.querySelectorAll('button')].find((button) => nameOf(button) === 'Remove Model 1')!;
    press(remove, 'Enter');
    await vi.waitFor(() => expect(value()).toEqual(['m3']));
});

test('a multiple Picker takes the last chip off on Backspace in an empty field only, and gives each chip its menu', async () => {
    const [value, setValue] = createSignal<readonly string[]>(['m1', 'm2']);
    const pressed: string[] = [];
    const m = mount(() => (
        <Picker
            label={text`Models`}
            multiple
            options={options(5)}
            value={value()}
            onChange={(next) => {
                setValue(next);
            }}
            chipMenu={(id) =>
                id === 'm1'
                    ? {
                          icon: 'public',
                          label: text`Share`,
                          items: [{ label: text`Hide`, onPress: () => void pressed.push(id) }],
                      }
                    : undefined
            }
        />
    ));
    cleanups.push(m.dispose);
    const buttons = () => [...m.host.querySelectorAll('[data-part=chip] button')].map(nameOf);
    expect(buttons()).toEqual(['Share', 'Remove Model 1', 'Remove Model 2']);
    const field = m.host.querySelector('[role=combobox]')!;
    type(field, 'x');
    press(field, 'Backspace');
    expect(value()).toEqual(['m1', 'm2']);
    type(field, '');
    press(field, 'Backspace');
    await vi.waitFor(() => expect(value()).toEqual(['m1']));
    const share = [...m.host.querySelectorAll('button')].find((button) => nameOf(button) === 'Share')!;
    await reach(share);
    press(share, 'Enter');
    await vi.waitFor(() => expect(m.host.querySelector('[role=menuitem]')).not.toBe(null));
    press(m.host.querySelector('[role=menuitem]')!, 'Enter');
    await vi.waitFor(() => expect(pressed).toEqual(['m1']));
});

test('a multiple Picker draws chips in their looks, the first 50 at once and the rest behind a button', async () => {
    const items = Array.from({ length: 53 }, (_, at) => ({
        id: String(at),
        label: named(`Tag ${at}`),
        ...(at === 0 ? { look: 'tag:0' } : {}),
    }));
    const m = mount(() => (
        <Picker
            label={text`Tags`}
            multiple
            options={items}
            value={items.map((item) => item.id)}
            onChange={() => undefined}
        />
    ));
    cleanups.push(m.dispose);
    const drawn = () => m.host.querySelectorAll('[data-part=chip][data-item]').length;
    expect(drawn()).toBe(50);
    expect(m.host.querySelector('[data-part=chip] [data-thing="tag:0"]')?.textContent).toBe('Tag 0');
    press(
        [...m.host.querySelectorAll('button')].find((button) => nameOf(button) === 'Show 3 more')!,
        'Enter',
    );
    await vi.waitFor(() => expect(drawn()).toBe(53));
});

test('a Picker given onTyped offers what is typed unless an option is labeled so, and shows a value no option has', async () => {
    const [value, setValue] = createSignal<string | null>(null);
    const typed: string[] = [];
    const m = mount(() => (
        <Picker
            label={text`Model`}
            options={options(3)}
            value={value()}
            onChange={(next) => {
                setValue(next);
            }}
            onTyped={(text) => {
                typed.push(text);
                setValue(text);
            }}
        />
    ));
    cleanups.push(m.dispose);
    const field = m.host.querySelector<HTMLInputElement>('[role=combobox]')!;
    const shown = () => [...m.host.querySelectorAll('[role=option]')].map((option) => option.textContent);
    type(field, 'Model 1');
    await vi.waitFor(() => expect(shown()).toEqual(['Model 1']));
    type(field, ' my-model ');
    await vi.waitFor(() => expect(shown()).toEqual(['Use “my-model”']));
    press(field, 'ArrowDown');
    press(field, 'Enter');
    await vi.waitFor(() => expect(typed).toEqual(['my-model']));
    expect(value()).toBe('my-model');
    await vi.waitFor(() => expect(field.value).toBe('my-model'));
});

// The editable combobox with list autocomplete of the WAI-ARIA APG:
// https://www.w3.org/WAI/ARIA/apg/patterns/combobox/examples/combobox-autocomplete-list/
test('a Picker is an APG combobox: a field controlling a listbox popup of grouped options, opened by Down', async () => {
    const [value, setValue] = createSignal<string | null>(null);
    const m = mount(() => (
        <Picker
            label={text`Preset`}
            options={[
                { id: 'a', label: named('Alpha'), group: named('Recent') },
                { id: 'b', label: named('Beta'), group: named('Sampling') },
                { id: 'c', label: named('Gamma'), group: named('Sampling') },
            ]}
            value={value()}
            onChange={(next) => {
                setValue(next);
            }}
        />
    ));
    cleanups.push(m.dispose);
    const field = m.host.querySelector<HTMLElement>('[role=combobox]')!;
    const listbox = document.getElementById(field.getAttribute('aria-controls')!)!;
    expect(field.tagName).toBe('INPUT');
    expect(nameOf(field)).toBe('Preset');
    expect(field.getAttribute('aria-autocomplete')).toBe('list');
    expect(listbox.getAttribute('role')).toBe('listbox');
    expect(listbox.getAttribute('popover')).not.toBeNull();
    expect(field.getAttribute('aria-expanded')).toBe('false');
    expect(listbox.hidden).toBe(true);
    expect(field.hasAttribute('aria-activedescendant')).toBe(false);

    press(field, 'ArrowDown', { altKey: true });
    await vi.waitFor(() => expect(field.getAttribute('aria-expanded')).toBe('true'));
    expect(listbox.hidden).toBe(false);
    expect(listbox.matches(':popover-open')).toBe(true);
    const groups = [...listbox.querySelectorAll('[role=group]')];
    expect(groups.map(nameOf)).toEqual(['Recent', 'Sampling']);
    expect(groups.map((group) => [...group.querySelectorAll('[role=option]')].map((o) => o.textContent))).toEqual([
        ['Alpha'],
        ['Beta', 'Gamma'],
    ]);

    press(field, 'Escape');
    await vi.waitFor(() => expect(field.getAttribute('aria-expanded')).toBe('false'));
    expect(listbox.hidden).toBe(true);
    expect(document.activeElement).toBe(field);

    press(field, 'ArrowDown');
    await vi.waitFor(() => expect(field.getAttribute('aria-expanded')).toBe('true'));
    press(field, 'ArrowDown');
    const active = () => document.getElementById(field.getAttribute('aria-activedescendant') ?? '');
    await vi.waitFor(() => expect(active()?.textContent).toBe('Beta'));
    expect(active()?.getAttribute('role')).toBe('option');
    expect(active()?.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(field);
    press(field, 'Enter');
    await vi.waitFor(() => expect(value()).toBe('b'));
    expect(field.getAttribute('aria-expanded')).toBe('false');
});
