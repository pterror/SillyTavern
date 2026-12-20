import { Show, createMemo, createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { Disclosure } from '@pterror/interact-solid/2/disclosure';
import { Slider } from '@pterror/interact-solid/2/slider';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { sent } from './change.ts';
import type { OnChange } from './change.ts';
import { formatOklch, parseColor } from './color.ts';
import type { Oklch } from './color.ts';
import { Standalone, useControl } from './field.tsx';
import { TextField } from './text-field.tsx';
import { useTextString } from './text.tsx';

const CHANNELS = [
    { key: 'l', label: text`Lightness`, max: 1, step: 0.005 },
    { key: 'c', label: text`Chroma`, max: 0.4, step: 0.002 },
    { key: 'h', label: text`Hue`, max: 360, step: 1 },
    { key: 'alpha', label: text`Opacity`, max: 1, step: 0.01 },
] as const;

/** Whether the page takes `css` as a color: what a style refuses it leaves empty. */
function valid(css: string): boolean {
    if (parseColor(css) !== null) return true;
    const probe = document.createElement('span');
    probe.style.color = css.trim();
    return probe.style.color !== '';
}

/**
 * A color: a swatch, its CSS (any CSS color may be typed), and lightness, chroma, hue and opacity sliders, which write
 * it as `oklch()`. Composed in the kit until interact has a color widget.
 */
export function ColorField(props: {
    label?: Text | undefined;
    value: string;
    disabled?: boolean | undefined;
    onChange: OnChange<string>;
}): JSX.Element {
    const control = useControl(props);
    const string = useTextString();
    const [draft, setDraft] = createSignal(() => props.value);
    const parsed = createMemo(() => parseColor(draft()));
    const send = (css: string) => {
        setDraft(css);
        if (css !== props.value) sent(control, props.onChange(css), () => setDraft(props.value));
    };
    const slide = (channel: keyof Oklch, value: number) => {
        const now = parsed();
        if (now !== null) setDraft(formatOklch({ ...now, [channel]: value }));
    };
    return (
        <Standalone state={control} kit="color-field">
            <span data-part="swatch" style={{ 'background-color': draft() }} aria-hidden="true" />
            <TextField
                label={props.label ?? text`Color`}
                value={draft()}
                disabled={props.disabled}
                onChange={(typed) => (valid(typed) ? send(typed.trim()) : Promise.reject(text`Not a color.`))}
            />
            <Show when={parsed()}>
                {(color) => (
                    <Disclosure
                        {...{
                            get label() {
                                return string(text`Adjust`);
                            },
                            get disabled() {
                                return props.disabled === true;
                            },
                        }}
                    >
                        {CHANNELS.map((channel) => (
                            <Slider
                                {...{
                                    get label() {
                                        return string(channel.label);
                                    },
                                    min: 0,
                                    get max() {
                                        return channel.max;
                                    },
                                    get step() {
                                        return channel.step;
                                    },
                                    get value() {
                                        return color()[channel.key];
                                    },
                                    get disabled() {
                                        return props.disabled === true;
                                    },
                                    onValueChange: (value: number) => {
                                        slide(channel.key, value);
                                    },
                                    onValueCommit: () => {
                                        send(draft());
                                    },
                                }}
                            />
                        ))}
                    </Disclosure>
                )}
            </Show>
        </Standalone>
    );
}
