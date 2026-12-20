import { createSignal, flush } from 'solid-js';
import { render } from '@solidjs/web';
import { expect, test, vi } from 'vite-plus/test';
import { Select } from '../src/select.tsx';

const OPTIONS = [
    { value: 'a', label: 'Apple' },
    { value: 'b', label: 'Banana' },
    { value: 'c', label: 'Cherry' },
];
const press = (element: HTMLElement, key: string) => {
    element.focus();
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    flush();
};
const listOf = (trigger: Element) => document.getElementById(trigger.getAttribute('aria-controls') ?? '');

/** `answer` is what onChange does with a choice; by default it takes it into `value` */
function mount(answer?: (next: string, take: () => void) => PromiseLike<unknown> | void) {
    const host = document.createElement('div');
    document.body.append(host);
    const [value, setValue] = createSignal('a');
    const [disabled, setDisabled] = createSignal(false);
    const changed: string[] = [];
    const dispose = render(
        () => (
            <Select
                id="fruit"
                label="Fruit"
                options={OPTIONS}
                value={value()}
                disabled={disabled()}
                onChange={(next) => {
                    changed.push(next);
                    const take = () => setValue(next);
                    if (answer === undefined) take();
                    else return answer(next, take);
                }}
            />
        ),
        host,
    );
    const trigger = host.querySelector<HTMLButtonElement>('#fruit')!;
    return {
        host,
        trigger,
        changed,
        setDisabled,
        dispose: () => {
            dispose();
            host.remove();
        },
    };
}

test('keeps its control id and chooses by keyboard', async () => {
    const s = mount();
    try {
        expect(s.trigger.getAttribute('role')).toBe('combobox');
        expect(s.trigger.textContent).toContain('Apple');
        press(s.trigger, 'ArrowDown');
        await vi.waitFor(() => expect(listOf(s.trigger)?.querySelectorAll('[role=option]')).toHaveLength(3));
        press(s.trigger, 'ArrowDown');
        press(s.trigger, 'Enter');
        await vi.waitFor(() => expect(s.changed).toEqual(['b']));
        expect(s.trigger.textContent).toContain('Banana');
        expect(s.trigger.getAttribute('aria-expanded')).toBe('false');
    } finally {
        s.dispose();
    }
});

test('restores the stored value after a rejected choice', async () => {
    const s = mount(() => undefined);
    try {
        press(s.trigger, 'c');
        await vi.waitFor(() => expect(listOf(s.trigger)?.querySelector('[data-active]')?.textContent).toBe('Cherry'));
        press(s.trigger, 'Enter');
        await vi.waitFor(() => expect(s.changed).toEqual(['c']));
        await vi.waitFor(() => expect(s.trigger.textContent).toContain('Apple'));
    } finally {
        s.dispose();
    }
});

test('closes without a choice when disabled while open', async () => {
    const s = mount();
    try {
        press(s.trigger, 'ArrowDown');
        expect(s.trigger.getAttribute('aria-expanded')).toBe('true');
        s.setDisabled(true);
        flush();
        expect(s.trigger.disabled).toBe(true);
        await vi.waitFor(() => expect(s.trigger.getAttribute('aria-expanded')).toBe('false'));
        press(s.trigger, 'ArrowDown');
        expect(s.trigger.getAttribute('aria-expanded')).toBe('false');
        expect(s.changed).toEqual([]);
    } finally {
        s.dispose();
    }
});

test('shows a choice while its promise is pending, then the stored value if it rejects', async () => {
    let refuse: () => void = () => undefined;
    const s = mount(
        () =>
            new Promise((_resolve, reject) => {
                refuse = () => reject(new Error('refused'));
            }),
    );
    try {
        press(s.trigger, 'b');
        press(s.trigger, 'Enter');
        await vi.waitFor(() => expect(s.changed).toEqual(['b']));
        await new Promise((resolve) => setTimeout(resolve, 0));
        flush();
        expect(s.trigger.textContent).toContain('Banana');
        refuse();
        await vi.waitFor(() => expect(s.trigger.textContent).toContain('Apple'));
    } finally {
        s.dispose();
    }
});

test('keeps a pending choice once the promise fulfills and the value follows', async () => {
    let accept: () => void = () => undefined;
    const s = mount(
        (_next, take) =>
            new Promise<void>((resolve) => {
                accept = () => {
                    take();
                    resolve();
                };
            }),
    );
    try {
        press(s.trigger, 'c');
        press(s.trigger, 'Enter');
        await vi.waitFor(() => expect(s.changed).toEqual(['c']));
        expect(s.trigger.textContent).toContain('Cherry');
        accept();
        await new Promise((resolve) => setTimeout(resolve, 0));
        flush();
        expect(s.trigger.textContent).toContain('Cherry');
    } finally {
        s.dispose();
    }
});
