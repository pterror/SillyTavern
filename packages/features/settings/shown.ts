import type { Field, SamplerSelect, SettingsView } from './protocol.ts';
import type { Option } from './settings-index.js';

export function bySamplerSelect(names: readonly string[] | undefined, select: SamplerSelect): boolean | undefined {
    if (names === undefined || !select.manual || select.visible.length === 0) return undefined;
    return names.some((name) => select.visible.includes(name));
}

// A text completion field with sampler select entries follows the sampler select when it decides; otherwise a field
// shows for its mode and backends.
export function isVisible(
    field: Pick<Field, 'mode' | 'backends' | 'samplers'>,
    api: SettingsView['api'],
    samplers?: SamplerSelect,
): boolean {
    if (field.mode !== undefined && field.mode !== api.mode) return false;
    const chosen = field.mode === 'text' && samplers ? bySamplerSelect(field.samplers, samplers) : undefined;
    return chosen ?? (field.backends === undefined || (api.backend !== '' && field.backends.includes(api.backend)));
}

// The options a field offers for `backend`, with their indexes in `options` (radio inputs are bound by index).
// The option holding `value` stays listed, so a value set under another backend still shows as set.
export function offeredOptions(
    field: { readonly options?: readonly Option[] | undefined },
    backend: SettingsView['api']['backend'],
    value: unknown,
): { option: Option; index: number }[] {
    return (field.options ?? []).flatMap((option, index) =>
        option.backends === undefined || (backend !== '' && option.backends.includes(backend)) || option.value === value
            ? [{ option, index }]
            : [],
    );
}
