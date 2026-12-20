import { Autocomplete } from '@st/page/autocomplete';
import type { Suggestion } from '@st/page/autocomplete';
import { Select as PageSelect } from '@st/page/select';
import { For, Show, createEffect, createSignal } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { LIVE_VIEW, VIEW, fieldOfId, samplerSelectOf } from '../protocol.ts';
import type { Field, Level, LiveView, Range, SamplerSelect, SettingsView } from '../protocol.ts';
import type { Option } from '../settings-index.js';
import { shownSourceOf, sourceLabel } from '../sources.ts';
import type { Shown } from '../sources.ts';
import { useUi } from '@st/page/context';

export function bySamplerSelect(names: readonly string[] | undefined, select: SamplerSelect): boolean | undefined {
    if (names === undefined || !select.manual || select.visible.length === 0) return undefined;
    return names.some((name) => select.visible.includes(name));
}

// A text completion field with sampler select entries follows the sampler select when it decides; otherwise a field
// shows for its mode and backends.
export function isVisible(field: Field, api: SettingsView['api'], samplers?: SamplerSelect): boolean {
    if (field.mode !== undefined && field.mode !== api.mode) return false;
    const chosen = field.mode === 'text' && samplers ? bySamplerSelect(field.samplers, samplers) : undefined;
    return chosen ?? (field.backends === undefined || (api.backend !== '' && field.backends.includes(api.backend)));
}

// The options a field offers for `backend`, with their indexes in `field.options` (radio inputs are bound by index).
// The option holding `value` stays listed, so a value set under another backend still shows as set.
export function offeredOptions(
    field: Field,
    backend: SettingsView['api']['backend'],
    value: unknown,
): { option: Option; index: number }[] {
    return (field.options ?? []).flatMap((option, index) =>
        option.backends === undefined || (backend !== '' && option.backends.includes(backend)) || option.value === value
            ? [{ option, index }]
            : [],
    );
}

export function useField(id: string) {
    const field = fieldOfId(id);
    if (!field) throw new Error(`unknown settings field: ${id}`);
    const { client } = useUi();
    const view = client.view<SettingsView>(VIEW);
    const [error, setError] = createSignal<string | null>(null);
    const value = () => view()?.values[field.setting];
    // The slider's top level, where writes go.
    const writeLevel = (): Level => view()?.range.to ?? 'default';
    const range = (): Range => view()?.ranges[field.setting] ?? { min: field.min, max: field.max, step: field.step };
    const shown = (): Shown | undefined => {
        const settingsView = view();
        const source = settingsView?.sources[field.setting];
        return source === undefined ? undefined : shownSourceOf(source, settingsView?.switches ?? {});
    };
    return {
        field,
        value,
        writeLevel,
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
        // The slider stop the value comes from; a preset's value comes from the stop switching the preset on.
        level: (): Level | 'unset' | undefined => {
            const settingsView = view();
            if (!settingsView) return undefined;
            return shown()?.level ?? (settingsView.range.from === 'default' ? undefined : 'unset');
        },
        source: (t: (text: string) => string): string | undefined => {
            const at = shown();
            const levels = view()?.levels ?? [];
            const nameOf = (level: Level) => levels.find((present) => present.level === level)?.name ?? null;
            return at === undefined ? undefined : sourceLabel(at, nameOf, t);
        },
        range,
        offered: () => offeredOptions(field, view()?.api.backend ?? '', value()),
        disabled: () => (view()?.range.to ?? 'default') === 'default',
        // True when the value comes from `range.to` and that level isn't `user`.
        unsettable: () => {
            const settingsView = view();
            return (
                !!settingsView &&
                settingsView.range.to !== 'user' &&
                settingsView.sources[field.setting] === settingsView.range.to
            );
        },
        error,
        set: async (next: unknown, showStored: () => void) => {
            setError(null);
            const result = await client.send('settings.set', {
                setting: field.setting,
                level: writeLevel(),
                value: next,
            });
            if (!result.ok) setError(result.error);
            showStored();
        },
        unset: () => void client.send('settings.unset', { setting: field.setting, level: writeLevel() }),
        reset: () => void client.send('settings.reset', { setting: field.setting, level: writeLevel() }),
    };
}

export type FieldState = ReturnType<typeof useField>;

export function FieldBlock(props: {
    id: string;
    class?: string;
    blockId?: string | undefined;
    children: (field: FieldState) => JSX.Element;
}) {
    const state = useField(props.id);
    const { client, t } = useUi();
    const view = client.view<SettingsView>(VIEW);
    // The field's links for the connected backend.
    const links = () => {
        const backend = view()?.api.backend ?? '';
        return (state.field.links ?? []).filter(
            (each) => each.backends === undefined || (backend !== '' && each.backends.includes(backend)),
        );
    };
    return (
        <Show when={state.visible()}>
            <div
                id={props.blockId}
                class={props.class ?? 'range-block'}
                data-field={props.id}
                data-settings-level={state.level()}
                title={state.source(t)}
            >
                {props.children(state)}
                <Show when={links().length > 0}>
                    <div class="settings_links flex-container">
                        <For each={links()}>
                            {(each) => (
                                <a href={each.url} target="_blank" rel="noopener noreferrer">
                                    {t(each.label)}
                                </a>
                            )}
                        </For>
                    </div>
                </Show>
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

export function Slider(props: { field: FieldState; counterId: string; variant?: 'block' | 'neo' | 'neo-wide' }) {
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

export function Select(props: { field: FieldState; class?: string; disabled?: boolean | undefined }) {
    const { t } = useUi();
    const field = () => props.field;
    return (
        <PageSelect
            class={props.class}
            id={field().field.id}
            label={t(field().field.label)}
            value={field().text()}
            disabled={field().disabled() || props.disabled === true}
            options={field()
                .offered()
                .map(({ option }) => ({
                    value: String(option.value),
                    label: t(option.label),
                }))}
            onChange={(value) => {
                const option = field().field.options?.find((option) => String(option.value) === value);
                return new Promise<void>((taken, refused) => {
                    void field().set(option ? option.value : value, () => {
                        if (field().text() === value) taken();
                        else refused(new Error('not stored'));
                    });
                });
            }}
        />
    );
}

export function TextArea(props: {
    field: FieldState;
    class?: string;
    rows?: number | undefined;
    placeholder?: string | undefined;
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

export function JsonArea(props: {
    field: FieldState;
    class?: string;
    rows?: number;
    placeholder?: string | undefined;
}) {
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

// Most options a pick lists at once; typing narrows the rest.
export const PICK_SHOWN = 12;
// Option values the pick adds for the typed text, set apart from the source's by a NUL no option holds.
const TYPED = '\u0000typed';
const RENAMED = '\u0000renamed';

// A `pick` field: a searchable list of its source's options (LIVE_VIEW) that also takes the typed text. A source that
// `edits` saves the typed text as a new option, and offers to rename and remove each option.
export function PickBox(props: { field: FieldState }) {
    const { client, t } = useUi();
    const live = client.view<LiveView>(LIVE_VIEW);
    const field = () => props.field.field;
    const list = () => live()?.picks[field().setting];
    const [query, setQuery] = createSignal('');
    const [open, setOpen] = createSignal(false);
    const [renaming, setRenaming] = createSignal<string | null>(null);
    const [error, setError] = createSignal<string | null>(null);
    const chosen = (): string[] => {
        const value = props.field.value();
        if (field().many === true) return Array.isArray(value) ? value.filter((each) => typeof each === 'string') : [];
        return typeof value === 'string' && value !== '' ? [value] : [];
    };
    const labelOf = (value: string) => list()?.options?.find((option) => option.value === value)?.label ?? value;
    const typed = () => query().trim();
    // Typing a secret: drawn masked, and neither echoed nor matched against the options.
    const secret = () => list()?.secret === true && renaming() === null;
    const matching = () => {
        const words = secret() ? '' : typed().toLowerCase();
        return (list()?.options ?? []).filter(
            (option) =>
                !(field().many === true && chosen().includes(option.value)) &&
                (words === '' ||
                    option.label.toLowerCase().includes(words) ||
                    option.value.toLowerCase().includes(words)),
        );
    };
    const options = (): Suggestion[] => {
        if (renaming() !== null)
            return typed() === '' ? [] : [{ value: RENAMED, label: `${t('Rename to')} “${typed()}”` }];
        const shown: Suggestion[] = matching().slice(0, PICK_SHOWN);
        if (typed() === '' || (!secret() && shown.some((option) => option.value === typed()))) return shown;
        const use = {
            value: TYPED,
            label:
                list()?.edits === true
                    ? t('Save what you typed as a new entry')
                    : secret()
                      ? t('Use what you typed')
                      : `${t('Use')} “${typed()}”`,
        };
        // Enter takes the first option: a typed secret is meant to be used, not swapped for a listed one.
        return secret() ? [use, ...shown] : [...shown, use];
    };
    const send = async (type: string, payload: unknown) => {
        setError(null);
        const result = await client.send(type, payload);
        if (!result.ok) setError(result.error);
    };
    const set = (value: string) => void props.field.set(field().many === true ? [...chosen(), value] : value, () => {});
    const done = () => {
        setQuery('');
        setRenaming(null);
        setOpen(false);
    };
    const choose = (value: string) => {
        const text = typed();
        const was = renaming();
        done();
        if (value === RENAMED && was !== null)
            void send('settings.pick.rename', { setting: field().setting, value: was, label: text });
        else if (value === TYPED && list()?.edits === true)
            void send('settings.pick.create', {
                setting: field().setting,
                level: props.field.writeLevel(),
                value: text,
            });
        else set(value === TYPED ? text : value);
    };
    // An option's group, shown on the first option of each run of the group.
    const groupHeading = (value: string): string | undefined => {
        const shown = options();
        const at = shown.findIndex((option) => option.value === value);
        const group = list()?.options?.find((option) => option.value === value)?.group;
        const previous =
            at > 0 ? list()?.options?.find((option) => option.value === shown[at - 1]!.value)?.group : undefined;
        return group !== undefined && group !== previous ? group : undefined;
    };
    const row = (value: string) => (
        <span class="settings_pick_option flex-container alignItemsCenter">
            <Show when={groupHeading(value)}>{(group) => <small class="settings_pick_group">{group()}</small>}</Show>
            <span class="flex1">{options().find((option) => option.value === value)?.label ?? value}</span>
            <Show when={list()?.edits === true && value !== TYPED && value !== RENAMED}>
                <button
                    type="button"
                    class="settings_pick_rename fa-solid fa-pen"
                    title={t('Rename')}
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={(event) => {
                        event.stopPropagation();
                        setRenaming(value);
                        setQuery(labelOf(value));
                    }}
                />
                <button
                    type="button"
                    class="settings_pick_remove fa-solid fa-trash-can"
                    title={t('Remove')}
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={(event) => {
                        event.stopPropagation();
                        void send('settings.pick.remove', { setting: field().setting, value });
                    }}
                />
            </Show>
        </span>
    );
    return (
        <div class="settings_pick flex-container flexFlowColumn wide100p" data-source={field().source}>
            <Show when={field().many === true}>
                <div class="settings_pick_chosen flex-container">
                    <For each={chosen()}>
                        {(value) => (
                            <span class="tag" data-value={value}>
                                {labelOf(value)}
                                <button
                                    type="button"
                                    class="settings_unset fa-solid fa-xmark"
                                    title={t('Remove')}
                                    disabled={props.field.disabled()}
                                    onClick={() =>
                                        void props.field.set(
                                            chosen().filter((each) => each !== value),
                                            () => {},
                                        )
                                    }
                                />
                            </span>
                        )}
                    </For>
                </div>
            </Show>
            <Autocomplete
                id={field().id}
                label={t(field().label)}
                placeholder={
                    renaming() !== null
                        ? t('New name')
                        : secret()
                          ? t('Choose, or type a new one')
                          : t('Search, or type a value')
                }
                masked={secret() && open()}
                class="text_pole"
                value={
                    open() || field().many === true ? query() : chosen()[0] === undefined ? '' : labelOf(chosen()[0]!)
                }
                open={open()}
                options={options()}
                status={
                    renaming() !== null
                        ? ''
                        : list()?.options === null
                          ? t('Loading…')
                          : matching().length > PICK_SHOWN
                            ? t('More match; type to narrow.')
                            : ''
                }
                onInput={(value) => {
                    setQuery(value);
                    setOpen(true);
                }}
                onOpen={(next) => {
                    if (!next) done();
                    else setOpen(true);
                }}
                onChoose={choose}
                renderItem={row}
            />
            <Show when={error()}>{(text) => <small class="settings_error">{text()}</small>}</Show>
        </div>
    );
}
