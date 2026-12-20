import { For, Show, createMemo, createSignal, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { useTab, useUi } from '@st/page/context';
import { ask } from '@st/page/dialog';
import { LevelName } from '@st/page/level';
import { switchingLevelOf } from '@st/protocol/levels';
import { GROUP_LABELS, VIEW } from '../protocol.ts';
import type { AnyPreset, PresetFile, PresetGroup, PresetStatement, PresetsView } from '../protocol.ts';
import { grouped, localStorageOrNull, recentOf, recentStore } from './listing.ts';

type PresetLevel = `preset:${string}`;
// The part of the settings view read here.
type LevelsView = {
    levels: { level: string; name: string | null; on?: boolean }[];
    switches: Partial<Record<PresetLevel, string>>;
    range: { from: string; to: string };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const isFile = (value: unknown): value is PresetFile =>
    isRecord(value) && typeof value['name'] === 'string' && isRecord(value['settings']);

const levelOf = (preset: AnyPreset): PresetLevel => `preset:${preset.key}`;

// `levels`: the level slider; switching acts at its top level. `statements`: an editor for a preset's statements.
// `storage`: where recently used presets are remembered.
export function PresetList(props: {
    levels?: JSX.Element;
    statements: (level: PresetLevel, statements: PresetStatement[]) => JSX.Element;
    storage?: Storage | null;
}) {
    const { t } = useUi();
    const { client } = useTab();
    const view = client.view<PresetsView>(VIEW);
    const settings = client.view<LevelsView>('settings');
    const recentKeys = recentStore(props.storage === undefined ? localStorageOrNull() : props.storage);
    const [recent, setRecent] = createSignal(recentKeys.read());
    const [query, setQuery] = createSignal('');
    const [open, setOpen] = createSignal<PresetGroup[]>([]);
    const [selected, setSelected] = createSignal<string | null>(null);
    const [creating, setCreating] = createSignal(false);
    const [busy, setBusy] = createSignal(false);
    const [error, setError] = createSignal('');
    let search: HTMLInputElement | undefined;
    let fileInput: HTMLInputElement | undefined;
    onSettled(() => search?.focus());

    const all = () => view()?.all ?? [];
    const groups = createMemo(() => grouped(all(), query().trim()));
    const recentShown = createMemo(() => recentOf(recent(), all()));
    const chosen = () => all().find((preset) => preset.key === selected()) ?? null;
    const top = () => settings()?.range.to ?? 'default';
    const nameOf = (level: string) => settings()?.levels.find((present) => present.level === level)?.name ?? null;
    const at = (preset: AnyPreset) => switchingLevelOf(levelOf(preset), settings()?.switches ?? {});
    const isOpen = (group: PresetGroup) => query().trim() !== '' || open().includes(group);
    const toggle = (group: PresetGroup) =>
        setOpen(open().includes(group) ? open().filter((other) => other !== group) : [...open(), group]);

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
    const taken = (name: string) => all().some((preset) => preset.name === name);
    const select = (preset: AnyPreset) => {
        setCreating(false);
        setSelected(preset.key);
    };
    const switchAtTop = async (preset: AnyPreset, on: boolean) => {
        await send('settings.switch', { level: levelOf(preset), on });
        if (on) setRecent(recentKeys.use(preset.key));
    };
    const rename = async (preset: AnyPreset) => {
        const to = await ask({ kind: 'input', message: t('Rename preset'), value: preset.name }, t);
        if (to !== null && to.trim() !== '' && to !== preset.name)
            await send('presets.all.rename', { name: preset.name, to });
    };
    const remove = async (preset: AnyPreset) => {
        if (!(await ask({ kind: 'confirm', message: t('Delete this preset?'), detail: preset.name }, t))) return;
        await send('presets.all.delete', { name: preset.name });
        setSelected(null);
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

    const [newName, setNewName] = createSignal('');
    const [newFrom, setNewFrom] = createSignal('');
    const create = async () => {
        const name = newName().trim();
        if (name === '') throw new Error(t('Name the preset.'));
        if (taken(name)) throw new Error(t('A preset with that name already exists.'));
        const from = newFrom();
        await send(
            'presets.all.create',
            from === ''
                ? { name }
                : from.startsWith('builtIn:')
                  ? { name, builtIn: from.slice('builtIn:'.length) }
                  : { name, from },
        );
        setCreating(false);
        setNewName('');
        setNewFrom('');
        setSelected(all().find((preset) => preset.name === name)?.key ?? null);
    };

    const row = (preset: AnyPreset) => (
        <div
            class="presets-row"
            role="button"
            tabindex="0"
            aria-current={selected() === preset.key ? 'true' : undefined}
            data-preset={preset.key}
            onClick={() => select(preset)}
            onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                select(preset);
            }}
        >
            <span class="presets-row-name">{preset.name}</span>
            <Show when={at(preset)}>{(level) => <LevelName level={level()} name={nameOf(level())} />}</Show>
        </div>
    );

    const button = (label: string, icon: string, operation: () => Promise<void> | void, text?: string) => (
        <button
            type="button"
            class="menu_button menu_button_icon"
            title={t(label)}
            aria-label={t(label)}
            disabled={busy() || !view()}
            onClick={() => {
                if (busy()) return;
                const done = operation();
                if (done) void run(() => done);
            }}
        >
            <i class={`fa-fw fa-solid ${icon}`} aria-hidden="true" />
            <Show when={text}>{(shown) => <span>{t(shown())}</span>}</Show>
        </button>
    );

    const detail = (preset: AnyPreset) => (
        <div class="presets-detail" data-preset={preset.key}>
            <div class="presets-detail-header">
                <h4 class="margin0 presets-detail-name">{preset.name}</h4>
                <span class="expander" />
                {button('Rename preset', 'fa-pencil', () => rename(preset))}
                {button('Export preset', 'fa-file-export', () => exportFile(preset))}
                {button('Delete the preset', 'fa-trash-can', () => remove(preset))}
            </div>
            <div class="presets-detail-switch">
                <Show when={at(preset)} fallback={<span>{t('Not switched on for this tab.')}</span>}>
                    {(level) => (
                        <span>
                            {t('Switched on at')} <LevelName level={level()} name={nameOf(level())} />
                        </span>
                    )}
                </Show>
                <Show when={top() !== 'default'}>
                    <Show
                        when={at(preset) === top()}
                        fallback={
                            <button
                                type="button"
                                class="menu_button menu_button_icon presets-switch-on"
                                disabled={busy()}
                                onClick={() => void run(() => switchAtTop(preset, true))}
                            >
                                <i class="fa-solid fa-toggle-on" aria-hidden="true" />
                                <span>
                                    {t('Switch on at')} <LevelName level={top()} name={nameOf(top())} />
                                </span>
                            </button>
                        }
                    >
                        <button
                            type="button"
                            class="menu_button menu_button_icon presets-switch-off"
                            disabled={busy()}
                            onClick={() => void run(() => switchAtTop(preset, false))}
                        >
                            <i class="fa-solid fa-toggle-off" aria-hidden="true" />
                            <span>
                                {t('Switch off at')} <LevelName level={top()} name={nameOf(top())} />
                            </span>
                        </button>
                    </Show>
                </Show>
            </div>
            {props.statements(levelOf(preset), preset.statements)}
        </div>
    );

    const createForm = () => (
        <form
            class="presets-create"
            onSubmit={(event) => {
                event.preventDefault();
                void run(create);
            }}
        >
            <h4 class="margin0">{t('New preset')}</h4>
            <label class="presets-field">
                <span>{t('Name')}</span>
                <input
                    class="text_pole presets-create-name"
                    value={newName()}
                    ref={(element) => queueMicrotask(() => element.focus())}
                    onInput={(event) => setNewName(event.currentTarget.value)}
                />
            </label>
            <label class="presets-field">
                <span>{t('Start from')}</span>
                <select
                    class="text_pole presets-create-from"
                    value={newFrom()}
                    onChange={(event) => setNewFrom(event.currentTarget.value)}
                >
                    <option value="">{t('Nothing')}</option>
                    <Show when={all().length > 0}>
                        <optgroup label={t('Your presets')}>
                            <For each={all()}>{(preset) => <option value={levelOf(preset)}>{preset.name}</option>}</For>
                        </optgroup>
                    </Show>
                    <Show when={(view()?.builtIn ?? []).length > 0}>
                        <optgroup label={t('Built-in')}>
                            <For each={view()?.builtIn ?? []}>
                                {(builtIn) => (
                                    <option value={`builtIn:${builtIn.id}`}>
                                        {builtIn.name} ({t(builtIn.label)})
                                    </option>
                                )}
                            </For>
                        </optgroup>
                    </Show>
                </select>
            </label>
            <div class="flex-container gap3px">
                <button type="submit" class="menu_button" disabled={busy()}>
                    {t('Create')}
                </button>
                <button type="button" class="menu_button" onClick={() => setCreating(false)}>
                    {t('Cancel')}
                </button>
            </div>
        </form>
    );

    return (
        <div class="presets-page" aria-busy={busy() ? 'true' : 'false'}>
            <div class="presets-header">
                <h3 class="margin0">{t('Presets')}</h3>
                <span class="expander" />
                {button(
                    'New preset',
                    'fa-file-circle-plus',
                    () => {
                        setSelected(null);
                        setCreating(true);
                    },
                    'New',
                )}
                {button('Import preset', 'fa-file-import', () => fileInput?.click(), 'Import')}
            </div>
            {props.levels}
            <Show when={error()}>
                {(message) => (
                    <div class="presets-notice" role="alert">
                        {message()}
                    </div>
                )}
            </Show>
            <div class="presets-columns">
                <div class="presets-list-column">
                    <input
                        ref={(element) => (search = element)}
                        class="text_pole presets-search"
                        type="search"
                        placeholder={t('Search presets…')}
                        aria-label={t('Search presets')}
                        value={query()}
                        onInput={(event) => setQuery(event.currentTarget.value)}
                    />
                    <div class="presets-list">
                        <Show when={query().trim() === '' && recentShown().length > 0}>
                            <section class="presets-section presets-recent">
                                <div class="presets-section-title">{t('Recent')}</div>
                                <For each={recentShown()}>{row}</For>
                            </section>
                        </Show>
                        <For each={groups()}>
                            {(entry) => (
                                <section class="presets-section" data-group={entry.group}>
                                    <button
                                        type="button"
                                        class="presets-section-title presets-group-toggle"
                                        aria-expanded={isOpen(entry.group) ? 'true' : 'false'}
                                        onClick={() => toggle(entry.group)}
                                    >
                                        <i
                                            class={[
                                                'fa-solid fa-fw',
                                                isOpen(entry.group) ? 'fa-chevron-down' : 'fa-chevron-right',
                                            ]}
                                            aria-hidden="true"
                                        />
                                        <span>{t(GROUP_LABELS[entry.group])}</span>
                                        <small class="presets-group-count">{entry.presets.length}</small>
                                    </button>
                                    <Show when={isOpen(entry.group)}>
                                        <For each={entry.presets}>{row}</For>
                                    </Show>
                                </section>
                            )}
                        </For>
                        <Show when={view() && groups().length === 0}>
                            <small class="presets-empty">
                                {all().length === 0 ? t('No presets yet.') : t('No preset matches.')}
                            </small>
                        </Show>
                    </div>
                </div>
                <div class="presets-open-column">
                    <Show
                        when={creating()}
                        fallback={
                            <Show when={chosen()} fallback={<small>{t('Pick a preset to see what it sets.')}</small>}>
                                {(preset) => detail(preset())}
                            </Show>
                        }
                    >
                        {createForm()}
                    </Show>
                </div>
            </div>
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
        </div>
    );
}
