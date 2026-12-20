import { createSignal } from 'solid-js';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { text } from '@st/protocol/text';
import { toElement } from '../src/host.ts';
import { Field, Form, Page, Section, Split, Switch, TextField } from '../src/index.ts';
import { deferred, mount, nameOf, press, type, view } from './mount.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

function mounted(draw: () => ReturnType<typeof view>) {
    const m = mount(() => toElement(draw()));
    cleanups.push(m.dispose);
    return m;
}

test('a page’s heading is level 1 and sections count down from it', () => {
    const m = mounted(() =>
        view(Page, {
            title: text`Response`,
            get children() {
                return view(Section, {
                    title: text`Sampling`,
                    get children() {
                        return view(Section, { title: text`Mirostat` });
                    },
                });
            },
        }),
    );
    const headings = [...m.host.querySelectorAll('h1, h2, h3, h4, h5, h6')].map(
        (heading) => `${heading.tagName} ${heading.textContent}`,
    );
    expect(headings).toEqual(['H1 Response', 'H2 Sampling', 'H3 Mirostat']);
});

test('a collapsible section’s heading is a disclosure button', async () => {
    const m = mounted(() =>
        view(Page, {
            title: text`Chat`,
            get children() {
                return view(Section, {
                    title: text`Streaming`,
                    collapsible: true,
                    get children() {
                        return view(Field, {
                            label: text`Stream`,
                            get children() {
                                return view(Switch, { value: true, onChange: () => undefined });
                            },
                        });
                    },
                });
            },
        }),
    );
    const button = m.host.querySelector('h2 button')!;
    expect(button.textContent).toBe('Streaming');
    expect(button.getAttribute('aria-expanded')).toBe('true');
    press(button, 'Enter');
    await vi.waitFor(() => expect(button.getAttribute('aria-expanded')).toBe('false'));
    expect(m.host.querySelector('[data-kit=section] [data-part=body]')?.hasAttribute('hidden')).toBe(true);
});

test('Split shows the detail with a back action', () => {
    const back = vi.fn();
    const [open, setOpen] = createSignal(false);
    const m = mounted(() =>
        view(Split, {
            list: text`Presets`,
            get detail() {
                return open() ? text`Preset detail` : undefined;
            },
            onBack: back,
        }),
    );
    const split = m.host.querySelector('[data-kit=split]')!;
    expect(split.getAttribute('data-showing')).toBe('list');
    setOpen(true);
    return vi.waitFor(() => {
        expect(split.getAttribute('data-showing')).toBe('detail');
        expect(nameOf(split.querySelector('[data-part=back] button')!)).toBe('Back');
    });
});

test('a Form submits on Enter, and its button shows the submission failing', async () => {
    const submitting = deferred();
    const submit = vi.fn(() => submitting.promise);
    const m = mounted(() =>
        view(Form, {
            submitLabel: text`Rename`,
            onSubmit: submit,
            get children() {
                return view(Field, {
                    label: text`Name`,
                    get children() {
                        return view(TextField, { value: 'Old', onChange: () => undefined });
                    },
                });
            },
        }),
    );
    const field = m.host.querySelector('input')!;
    type(field, 'New');
    press(field, 'Enter');
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    const button = m.host.querySelector('[data-part=submit] [data-kit=button]')!;
    expect(button.getAttribute('aria-busy')).toBe('true');
    submitting.reject(text`That name is taken.`);
    await vi.waitFor(() => expect(button.querySelector('[data-part=note]')?.textContent).toBe('That name is taken.'));
});
