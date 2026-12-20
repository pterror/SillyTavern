import { For, Show, createMemo, createSignal } from 'solid-js';
import { Autocomplete } from '@st/page/autocomplete';
import { useTab, useUi } from '@st/page/context';
import { LevelName } from '@st/page/level';
import { switchingLevelOf } from '@st/protocol/levels';
import { VIEW } from '../protocol.ts';
import type { AnyPreset, PresetsView } from '../protocol.ts';
import { localStorageOrNull, matches, offeredOn, recentFirst, recentStore } from './listing.ts';

// Most matches the picker lists at once; typing narrows the rest.
export const PICKER_SHOWN = 8;

type PresetLevel = `preset:${string}`;
// The part of the settings view read here.
type PageView = {
    levels: { level: string; name: string | null }[];
    places: Record<string, string[]>;
    switches: Partial<Record<PresetLevel, string>>;
    range: { from: string; to: string };
};

const levelOf = (preset: AnyPreset): PresetLevel => `preset:${preset.key}`;

// Picks which of the presets offered on the page of place `place` (`offeredOn`) is on at the top of the tab's range:
// switching one on there switches off the others on there. Hidden if the page offers none.
export function PagePresets(props: { place: string; storage?: Storage | null }) {
    const { t } = useUi();
    const { client } = useTab();
    const presets = client.view<PresetsView>(VIEW);
    const settings = client.view<PageView>('settings');
    const recentKeys = recentStore(props.storage === undefined ? localStorageOrNull() : props.storage);
    const [recent, setRecent] = createSignal(recentKeys.read());
    const [query, setQuery] = createSignal('');
    const [open, setOpen] = createSignal(false);
    const [error, setError] = createSignal('');

    const offered = createMemo(() => offeredOn(presets()?.all ?? [], settings()?.places[props.place] ?? []));
    const top = () => settings()?.range.to ?? 'default';
    const nameOf = (level: string) => settings()?.levels.find((present) => present.level === level)?.name ?? null;
    const at = (preset: AnyPreset) => switchingLevelOf(levelOf(preset), settings()?.switches ?? {});
    const onAtTop = () => offered().filter((preset) => at(preset) === top());
    const elsewhere = () =>
        offered().flatMap((preset) => {
            const level = at(preset);
            return level === null || level === top() ? [] : [{ preset, level }];
        });
    const matching = createMemo(() =>
        recentFirst(recent(), offered()).filter((preset) => matches(preset.name, query().trim())),
    );

    const send = async (type: string, payload: Record<string, unknown>) => {
        const result = await client.send(type, payload);
        if (!result.ok) throw new Error(result.error);
    };
    const choose = async (key: string) => {
        const chosen = offered().find((preset) => preset.key === key);
        if (chosen === undefined) return;
        setOpen(false);
        setQuery('');
        setError('');
        try {
            const others = onAtTop().filter((preset) => preset.key !== key);
            if (at(chosen) !== top()) await send('settings.switch', { level: levelOf(chosen), on: true });
            for (const other of others) await send('settings.switch', { level: levelOf(other), on: false });
            setRecent(recentKeys.use(key));
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : String(reason));
        }
    };

    return (
        <Show when={offered().length > 0}>
            <div class="page-presets" data-place={props.place}>
                <div class="page-presets-state">
                    <Show
                        when={onAtTop().length > 0}
                        fallback={
                            <span class="page-presets-none">
                                {t('No preset on at')} <LevelName level={top()} name={nameOf(top())} />
                            </span>
                        }
                    >
                        <For each={onAtTop()}>
                            {(preset) => (
                                <span class="page-presets-on" data-preset={preset.key}>
                                    <b>{preset.name}</b> {t('on at')} <LevelName level={top()} name={nameOf(top())} />
                                </span>
                            )}
                        </For>
                    </Show>
                    <For each={elsewhere()}>
                        {(entry) => (
                            <span class="page-presets-elsewhere" data-preset={entry.preset.key}>
                                {entry.preset.name} {t('on at')}{' '}
                                <LevelName level={entry.level} name={nameOf(entry.level)} />
                            </span>
                        )}
                    </For>
                </div>
                <Show when={top() !== 'default'}>
                    <Autocomplete
                        id={`page-presets-${props.place.replace(/[^A-Za-z0-9]+/g, '-')}`}
                        label={t('Switch on a preset')}
                        placeholder={t('Search presets…')}
                        class="text_pole page-presets-search"
                        value={query()}
                        open={open()}
                        options={matching()
                            .slice(0, PICKER_SHOWN)
                            .map((preset) => ({ value: preset.key, label: preset.name }))}
                        status={
                            matching().length === 0
                                ? t('No preset matches.')
                                : matching().length > PICKER_SHOWN
                                  ? t('More presets match; type to narrow.')
                                  : ''
                        }
                        onInput={(value) => {
                            setQuery(value);
                            setOpen(true);
                        }}
                        onOpen={setOpen}
                        onChoose={(key) => void choose(key)}
                    />
                </Show>
                <Show when={error()}>
                    {(message) => (
                        <small class="page-presets-error" role="alert">
                            {message()}
                        </small>
                    )}
                </Show>
            </div>
        </Show>
    );
}
