import { elementSetup } from '@st/page/element';
import { Select as PageSelect } from '@st/page/select';
import { Show, createEffect, createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { FIELDS, VIEW, samplerSelectOf, zenOf } from '../protocol.ts';
import type { Field, Level, Range, SamplerSelect, SettingsView } from '../protocol.ts';
import { useUi } from '@st/page/context';

const byId = new Map(FIELDS.map((field) => [field.id, field]));

export function forBackend(rule: Field['textgen'], backend: string): boolean {
    if (rule === undefined) return true;
    const types = 'only' in rule ? rule.only : rule.except;
    const listed = types.includes(backend) || types.includes('all');
    return 'only' in rule ? listed : !listed;
}

export function bySamplerSelect(names: readonly string[] | undefined, select: SamplerSelect): boolean | undefined {
    if (names === undefined || !select.manual || select.visible.length === 0) return undefined;
    return names.some((name) => select.visible.includes(name));
}

export function isVisible(field: Field, api: SettingsView['api'], samplers?: SamplerSelect): boolean {
    if (field.api && !field.api.includes(api.main)) return false;
    if (field.family === 'cc' && field.sources && !field.sources.includes(api.source)) return false;
    if (field.family === 'textgen') {
        const chosen = samplers ? bySamplerSelect(field.samplers, samplers) : undefined;
        return chosen ?? forBackend(field.textgen, api.textgen);
    }
    return true;
}

export function useField(id: string) {
    const field = byId.get(id);
    if (!field) throw new Error(`No settings field ${id}`);
    const { client } = useUi();
    const view = client.view<SettingsView>(VIEW);
    const [error, setError] = createSignal<string | null>(null);
    const value = () => view()?.values[field.path];
    const range = (): Range => view()?.ranges[field.id] ?? { min: field.min, max: field.max, step: field.step };
    return {
        field,
        value,
        number: () => {
            const current = value();
            return typeof current === 'number' ? current : Number(current ?? 0);
        },
        text: () => {
            const current = value();
            return typeof current === 'string' ? current : typeof current === 'number' ? String(current) : '';
        },
        visible: () => {
            const settingsView = view();
            return !!settingsView && isVisible(field, settingsView.api, samplerSelectOf(settingsView));
        },
        zen: () => view()?.zen === true,
        level: (): Level | 'unset' | undefined => {
            const settingsView = view();
            if (!settingsView) return undefined;
            return settingsView.sources[field.path] ?? (settingsView.range.from === 'default' ? undefined : 'unset');
        },
        range,
        disabled: () => (view()?.range.to ?? 'default') === 'default',
        unsettable: () => {
            const settingsView = view();
            return (
                !!settingsView &&
                ['group', 'character'].includes(settingsView.range.to) &&
                settingsView.sources[field.path] === settingsView.range.to
            );
        },
        error,
        set: async (next: unknown, showStored: () => void) => {
            setError(null);
            const result = await client.send('settings.set', { path: field.path, value: next });
            if (!result.ok) setError(result.error);
            showStored();
        },
        unset: () => void client.send('settings.unset', { path: field.path }),
        reset: () => void client.send('settings.reset', { path: field.path }),
    };
}

export type FieldState = ReturnType<typeof useField>;

export function FieldBlock(props: {
    id: string;
    class?: string;
    blockId?: string;
    children: (field: FieldState) => JSX.Element;
}) {
    const state = useField(props.id);
    return (
        <Show when={state.visible()}>
            <div
                id={props.blockId}
                class={props.class ?? 'range-block'}
                data-field={props.id}
                data-settings-level={state.level()}
            >
                {props.children(state)}
                <Show when={state.error()}>{(text) => <small class="settings_error">{text()}</small>}</Show>
            </div>
        </Show>
    );
}

export function UnsetButton(props: { field: FieldState }) {
    const { t } = useUi();
    return (
        <Show when={props.field.unsettable()}>
            <button
                type="button"
                class="settings_unset fa-solid fa-xmark"
                title={t('Remove override')}
                onClick={() => props.field.unset()}
            />
        </Show>
    );
}

function numeric(field: FieldState) {
    let input: HTMLInputElement | undefined;
    createEffect(
        () => ({ ...field.range(), value: field.number() }),
        ({ min, max, step, value }) => {
            if (!input) return;
            for (const [name, bound] of [
                ['min', min],
                ['max', max],
                ['step', step],
            ] as const) {
                if (bound === undefined) input.removeAttribute(name);
                else input.setAttribute(name, String(bound));
            }
            input.value = String(value);
        },
    );
    return (element: HTMLInputElement) => {
        input = element;
    };
}

function wheelStep(field: FieldState, input: HTMLInputElement, event: WheelEvent) {
    if (document.activeElement !== input) return;
    event.preventDefault();
    const step = input.step === '' || input.step === 'any' ? 1 : Number(input.step);
    const { min, max } = field.range();
    let next = Number(input.value) + (event.deltaY < 0 ? step : -step);
    if (min !== undefined) next = Math.max(min, next);
    if (max !== undefined) next = Math.min(max, next);
    const decimals = (String(step).split('.')[1] ?? '').length;
    void field.set(Number(next.toFixed(decimals)), () => (input.value = String(field.number())));
}

export function Slider(props: {
    field: FieldState;
    counterId: string;
    variant?: 'block' | 'neo' | 'neo-wide';
    unlocked?: boolean;
}) {
    return (
        <Show
            when={props.field.zen()}
            fallback={<PlainSlider field={props.field} counterId={props.counterId} variant={props.variant} />}
        >
            <ZenSlider field={props.field} unlocked={props.unlocked === true} />
        </Show>
    );
}

function PlainSlider(props: {
    field: FieldState;
    counterId: string;
    variant: 'block' | 'neo' | 'neo-wide' | undefined;
}) {
    const field = () => props.field;
    const send = (input: HTMLInputElement) =>
        void field().set(Number(input.value), () => (input.value = String(field().number())));
    const counter = () => (
        <input
            class="neo-range-input"
            type="number"
            id={props.counterId}
            data-for={field().field.id}
            ref={numeric(field())}
            disabled={field().disabled()}
            onChange={(event) => send(event.currentTarget)}
            onWheel={(event) => wheelStep(field(), event.currentTarget, event)}
        />
    );
    return (
        <Show
            when={props.variant === 'neo' || props.variant === 'neo-wide'}
            fallback={<BlockSlider field={props.field} counterId={props.counterId} />}
        >
            <input
                class="neo-range-slider"
                type="range"
                id={field().field.id}
                ref={numeric(field())}
                disabled={field().disabled()}
                onChange={(event) => send(event.currentTarget)}
            />
            <Show when={props.variant === 'neo-wide'} fallback={counter()}>
                <div data-randomization-disabled="true" class="wide100p">
                    {counter()}
                </div>
            </Show>
        </Show>
    );
}

function BlockSlider(props: { field: FieldState; counterId: string }) {
    const field = () => props.field;
    const send = (input: HTMLInputElement) =>
        void field().set(Number(input.value), () => (input.value = String(field().number())));
    return (
        <div class="range-block-range-and-counter">
            <div class="range-block-range">
                <input
                    type="range"
                    id={field().field.id}
                    ref={numeric(field())}
                    disabled={field().disabled()}
                    onChange={(event) => send(event.currentTarget)}
                />
            </div>
            <div class="range-block-counter">
                <input
                    type="number"
                    id={props.counterId}
                    data-for={field().field.id}
                    ref={numeric(field())}
                    disabled={field().disabled()}
                    onChange={(event) => send(event.currentTarget)}
                    onWheel={(event) => wheelStep(field(), event.currentTarget, event)}
                />
            </div>
        </div>
    );
}

export function NumberBox(props: { field: FieldState; class?: string }) {
    const field = () => props.field;
    return (
        <input
            type="number"
            class={props.class ?? 'text_pole'}
            id={field().field.id}
            ref={numeric(field())}
            disabled={field().disabled()}
            onChange={(event) => {
                const input = event.currentTarget;
                void field().set(Number(input.value), () => (input.value = String(field().number())));
            }}
            onWheel={(event) => wheelStep(field(), event.currentTarget, event)}
        />
    );
}

export function Checkbox(props: { field: FieldState }) {
    const field = () => props.field;
    return (
        <input
            type="checkbox"
            id={field().field.id}
            checked={field().value() === true}
            disabled={field().disabled()}
            onChange={(event) => {
                const box = event.currentTarget;
                void field().set(box.checked, () => (box.checked = field().value() === true));
            }}
        />
    );
}

export function Select(props: {
    field: FieldState;
    class?: string;
    keys?: Record<string, string>;
    disabled?: boolean;
}) {
    const { t } = useUi();
    const field = () => props.field;
    return (
        <PageSelect
            class={props.class}
            id={field().field.id}
            label={t(field().field.label)}
            value={field().text()}
            disabled={field().disabled() || props.disabled === true}
            options={(field().field.options ?? []).map((option) => ({
                value: String(option.value),
                label: t(option.label, props.keys?.[String(option.value)]),
            }))}
            onChange={(value, reject) => {
                const option = field().field.options?.find((option) => String(option.value) === value);
                void field().set(option ? option.value : value, () => {
                    if (field().text() !== value) reject();
                });
            }}
        />
    );
}

export function TextArea(props: {
    field: FieldState;
    class?: string;
    rows?: number;
    placeholder?: string;
    name?: string | undefined;
}) {
    const field = () => props.field;
    return (
        <textarea
            id={field().field.id}
            class={props.class ?? 'text_pole textarea_compact autoSetHeight'}
            name={props.name}
            rows={props.rows ?? 3}
            placeholder={props.placeholder ?? '—'}
            value={field().text()}
            disabled={field().disabled()}
            onChange={(event) => {
                const area = event.currentTarget;
                void field().set(area.value, () => (area.value = field().text()));
            }}
        />
    );
}

export function Radio(props: { field: FieldState; index: number; name: string }) {
    const field = () => props.field;
    const option = () => field().field.options?.[props.index];
    return (
        <input
            type="radio"
            id={field().field.inputs?.[props.index]}
            name={props.name}
            value={String(option()?.value ?? '')}
            checked={field().value() === option()?.value}
            disabled={field().disabled()}
            onChange={(event) => {
                const radio = event.currentTarget;
                void field().set(option()?.value, () => (radio.checked = field().value() === option()?.value));
            }}
        />
    );
}

function ZenSlider(props: { field: FieldState; unlocked: boolean }) {
    const { focusActions, t } = useUi();
    const field = () => props.field;
    const zen = () => zenOf(field().field.id);
    const values = () => (props.unlocked ? zen().unlockedValues : undefined) ?? zen().values;
    const [dragged, setDragged] = createSignal<number | null>(null);
    const range = () => {
        const named = values();
        if (named) return { min: 0, max: named.length - 1, step: 1 };
        const { min = 0, max = 1 } = field().range();
        return { min, max, step: (max - min) / zen().steps };
    };
    const positionOf = (value: number) => {
        const named = values();
        if (!named) return value;
        const index = named.indexOf(value);
        if (index !== -1) return index;
        const standIn = zen().standIn;
        return standIn === undefined ? 0 : Math.max(0, named.indexOf(standIn));
    };
    const valueAt = (position: number) => values()?.[position] ?? position;
    const position = () => dragged() ?? positionOf(field().number());
    const fraction = () => {
        const { min, max } = range();
        return max === min ? 0 : (position() - min) / (max - min);
    };
    const text = () => {
        const value = valueAt(position());
        if (value === zen().off) return t('Off');
        if (zen().all !== undefined && value === zen().all) return t('All');
        return values() ? String(value) : value.toFixed(zen().decimals);
    };
    const snap = (track: HTMLElement, clientX: number) => {
        const rect = track.getBoundingClientRect();
        const { min, max, step } = range();
        const raw = min + Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * (max - min);
        return Math.min(max, Math.max(min, min + Math.round((raw - min) / step) * step));
    };
    const commit = (value: number) => {
        const decimals = values() ? 0 : zen().decimals;
        void field().set(Number(value.toFixed(decimals)), () => setDragged(null));
    };
    return (
        <>
            <input type="range" id={field().field.id} ref={numeric(field())} hidden />
            <div
                id={`${field().field.id}_zenslider`}
                class="ui-slider ui-corner-all ui-slider-horizontal ui-widget ui-widget-content"
                style={{ width: '100%' }}
                onPointerDown={(event) => {
                    if (field().disabled() || event.target !== event.currentTarget) return;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    setDragged(snap(event.currentTarget, event.clientX));
                }}
                onPointerMove={(event) => {
                    if (dragged() !== null) setDragged(snap(event.currentTarget, event.clientX));
                }}
                onPointerUp={() => {
                    const at = dragged();
                    if (at === null) return;
                    setDragged(null);
                    commit(valueAt(at));
                }}
            >
                <span
                    class="ui-slider-handle ui-corner-all ui-state-default"
                    tabindex="0"
                    contenteditable={values() === undefined && !field().disabled()}
                    style={{
                        left: `${fraction() * 100}%`,
                        'margin-left': `${-fraction() * 50}px`,
                        color: valueAt(position()) === zen().off ? 'rgba(128,128,128,0.5)' : '',
                    }}
                    ref={elementSetup<HTMLSpanElement>((handle) =>
                        focusActions.attach(handle, { confirm: () => handle.blur() }),
                    )}
                    onBlur={(event) => {
                        if (values() !== undefined) return;
                        const typed = Number.parseFloat(event.currentTarget.textContent);
                        const handle = event.currentTarget;
                        if (Number.isFinite(typed) && typed !== field().number()) {
                            void field().set(typed, () => (handle.textContent = text()));
                        } else handle.textContent = text();
                    }}
                >
                    {text()}
                </span>
            </div>
        </>
    );
}

export function JsonArea(props: { field: FieldState; class?: string; rows?: number; placeholder?: string }) {
    const { t } = useUi();
    const field = () => props.field;
    const [invalid, setInvalid] = createSignal(false);
    const displayedText = () => {
        const value = field().value();
        return value === null || value === undefined ? '' : JSON.stringify(value, null, 2);
    };
    return (
        <>
            <textarea
                id={field().field.id}
                class={props.class ?? 'text_pole textarea_compact monospace'}
                rows={props.rows ?? 4}
                placeholder={props.placeholder}
                value={displayedText()}
                disabled={field().disabled()}
                onChange={(event) => {
                    const text = event.currentTarget.value.trim();
                    let parsed: unknown = null;
                    if (text !== '') {
                        try {
                            parsed = JSON.parse(text);
                        } catch {
                            setInvalid(true);
                            return;
                        }
                    }
                    setInvalid(false);
                    void field().set(parsed, () => {});
                }}
            />
            <Show when={invalid()}>
                <small class="settings_error">{t('Invalid JSON.')}</small>
            </Show>
        </>
    );
}
