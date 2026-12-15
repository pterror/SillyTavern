import { For, Show, createSignal } from 'solid-js';
import { useUi } from '@st/page/context';
import { ask } from '@st/page/dialog';
import { levelName } from '@st/protocol/levels';
import { VIEW } from '../protocol.ts';
import type { AnyPreset, PresetFile, PresetsView } from '../protocol.ts';

// The settings area's view, as far as the list reads it: the slider's levels, a new preset's possible sources.
type LevelsView = { levels: { level: string; name: string | null }[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const isFile = (value: unknown): value is PresetFile =>
    isRecord(value) && typeof value['name'] === 'string' && isRecord(value['settings']);

// Every preset: each switched on or off at the top of the slider's range, renamed, exported or deleted; a new one empty
// or copying what a level of the slider states, or imported from a file the list exported.
export function PresetList() {
    const { client, t } = useUi();
    const view = client.view<PresetsView>(VIEW);
    const levels = client.view<LevelsView>('settings');
    const [busy, setBusy] = createSignal(false);
    const [error, setError] = createSignal('');
    let fileInput: HTMLInputElement | undefined;

    const run = async (operation: () => Promise<void>) => {
        if (busy()) return;
        setBusy(true);
        setError('');
        try {
            await operation();
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : String(reason));
        } finally {
            setBusy(false);
        }
    };
    const send = async (type: string, payload: Record<string, unknown>) => {
        const result = await client.send(type, payload);
        if (!result.ok) throw new Error(result.error);
    };
    const taken = (name: string) => view()?.all.some((preset) => preset.name === name) === true;
    const create = async () => {
        const name = await ask({ kind: 'input', message: t('Preset name:'), value: '' }, t);
        if (name === null || name.trim() === '') return;
        const sources = (levels()?.levels ?? []).filter((present) => present.level !== 'default');
        const from = await ask(
            {
                kind: 'pick',
                message: t('Start the preset from'),
                options: [
                    { id: '', label: t('Nothing') },
                    ...sources.map((present) => ({
                        id: present.level,
                        label: present.name === null ? t(levelName(present.level)) : present.name,
                    })),
                ],
            },
            t,
        );
        if (from === null) return;
        await send('presets.all.create', from === '' ? { name } : { name, from });
    };
    const rename = async (preset: AnyPreset) => {
        const to = await ask({ kind: 'input', message: t('Rename preset'), value: preset.name }, t);
        if (to !== null && to.trim() !== '' && to !== preset.name)
            await send('presets.all.rename', { name: preset.name, to });
    };
    const remove = async (preset: AnyPreset) => {
        if (await ask({ kind: 'confirm', message: t('Delete this preset?'), detail: preset.name }, t))
            await send('presets.all.delete', { name: preset.name });
    };
    const exportFile = (preset: AnyPreset) => {
        const file: PresetFile = { name: preset.name, settings: preset.settings };
        const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 4)], { type: 'application/json' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = `${preset.name}.json`;
        link.click();
        URL.revokeObjectURL(url);
    };
    const importFile = async (file: File) => {
        const parsed: unknown = JSON.parse(await file.text());
        if (!isFile(parsed)) throw new Error(t('Invalid file'));
        const overwrite = taken(parsed.name);
        if (overwrite && !(await ask({ kind: 'confirm', message: t('Preset name already exists. Overwrite?') }, t)))
            return;
        await send('presets.all.import', { name: parsed.name, settings: parsed.settings, overwrite });
    };
    const button = (label: string, icon: string, operation: () => Promise<void> | void) => (
        <button
            type="button"
            class="menu_button menu_button_icon"
            title={t(label)}
            aria-label={t(label)}
            disabled={busy() || !view()}
            onClick={() => void run(async () => operation())}
        >
            <i class={`fa-fw fa-solid ${icon}`} aria-hidden="true" />
        </button>
    );
    return (
        <section class="st-preset-list" aria-label={t('Presets')} aria-busy={busy() ? 'true' : 'false'}>
            <div class="margin0 title_restorable standoutHeader">
                <strong>{t('Presets')}</strong>
                <div class="flex-container gap3px">
                    {button('New preset', 'fa-file-circle-plus', create)}
                    {button('Import preset', 'fa-file-import', () => fileInput?.click())}
                </div>
            </div>
            <ul>
                <For each={view()?.all ?? []}>
                    {(preset) => (
                        <li class="flex-container alignItemsCenter gap3px">
                            <label class="checkbox_label flex1" title={t('Read at the top of the range')}>
                                <input
                                    type="checkbox"
                                    checked={preset.on}
                                    disabled={busy()}
                                    onChange={(event) => {
                                        const on = event.currentTarget.checked;
                                        event.currentTarget.checked = preset.on;
                                        void run(() => send('presets.all.switch', { name: preset.name, on }));
                                    }}
                                />
                                <span>{preset.name}</span>
                            </label>
                            {button('Rename preset', 'fa-pencil', () => rename(preset))}
                            {button('Export preset', 'fa-file-export', () => exportFile(preset))}
                            {button('Delete the preset', 'fa-trash-can', () => remove(preset))}
                        </li>
                    )}
                </For>
            </ul>
            <input
                ref={(element) => {
                    fileInput = element;
                }}
                type="file"
                hidden
                accept=".json"
                onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    if (file) void run(() => importFile(file));
                }}
            />
            <Show when={error()}>{(message) => <p role="alert">{message()}</p>}</Show>
        </section>
    );
}
