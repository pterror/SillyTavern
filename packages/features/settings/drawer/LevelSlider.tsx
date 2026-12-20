import { For, Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { VIEW } from '../protocol.ts';
import type { Level, SettingsView } from '../protocol.ts';
import { rangeOfStops, stopCounts, stopIndexOf, stopsOf } from '../sources.ts';
import { useTab, useUi } from '@st/page/context';
import { LevelName } from '@st/page/level';
import { Cycles, Statements } from './statements.tsx';

// Stops are the levels that aren't presets; a preset's values count at the stop of the level switching it on.
// `chat`: for pages acting on a chat, an element naming the chat whose levels are shown, with a picker for another.
export function LevelSlider(props: { chat?: JSX.Element }) {
    const { client } = useTab();
    const { t } = useUi();
    const view = client.view<SettingsView>(VIEW);
    const stops = () => stopsOf(view()?.levels ?? []);
    const counts = () => stopCounts(view()?.counts ?? {}, view()?.switches ?? {});
    const nameOf = (level: Level) => view()?.levels.find((present) => present.level === level)?.name ?? null;
    const presetsAt = (level: Level) =>
        Object.entries(view()?.switches ?? {}).flatMap(([preset, by]) =>
            by === level ? [nameOf(preset as Level) ?? preset] : [],
        );
    const from = () => Math.max(0, stopIndexOf(stops(), view()?.range.from ?? 'default'));
    const to = () => Math.max(0, stopIndexOf(stops(), view()?.range.to ?? 'user'));
    const move = (which: 'from' | 'to', position: number, input: HTMLInputElement) => {
        const range = rangeOfStops(stops(), which === 'from' ? position : from(), which === 'to' ? position : to());
        if (!range) return;
        void client.send('settings.range', range).then((result) => {
            if (!result.ok) input.value = String(which === 'from' ? from() : to());
        });
    };
    return (
        <div class="settings_level_range">
            {props.chat}
            <div class="settings_level_track">
                <input
                    type="range"
                    class="settings_level_from"
                    min={0}
                    max={stops().length - 1}
                    step={1}
                    value={from()}
                    onChange={(event) => move('from', Number(event.currentTarget.value), event.currentTarget)}
                />
                <input
                    type="range"
                    class="settings_level_to"
                    min={0}
                    max={stops().length - 1}
                    step={1}
                    value={to()}
                    onChange={(event) => move('to', Number(event.currentTarget.value), event.currentTarget)}
                />
            </div>
            <div class="settings_level_labels">
                <For each={stops()}>
                    {(stop, position) => (
                        <span
                            class={[
                                'settings_level_label',
                                { settings_level_in_range: position() >= from() && position() <= to() },
                            ]}
                            data-level={stop.present.level}
                            title={
                                stop.present.level === 'model'
                                    ? (stop.present.name ?? undefined)
                                    : presetsAt(stop.present.level).length === 0
                                      ? undefined
                                      : `${t('Presets switched on here:')} ${presetsAt(stop.present.level).join(', ')}`
                            }
                        >
                            {/* The model stop names its template only in the title, keeping the slider narrow. */}
                            <LevelName
                                level={stop.present.level}
                                name={stop.present.level === 'model' ? null : stop.present.name}
                            />

                            <Show when={stop.present.level !== 'default' && (counts()[stop.present.level] ?? 0) > 0}>
                                <small class="settings_level_count">{counts()[stop.present.level]}</small>
                            </Show>
                        </span>
                    )}
                </For>
            </div>
            <Cycles />
            <Statements />
        </div>
    );
}
