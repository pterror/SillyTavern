import { For, Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { DEFAULT_RANGE, VIEW, isPresetLevel } from '../protocol.ts';
import type { Level, PresentLevel, SettingsView } from '../protocol.ts';
import { useTab, useUi } from '@st/page/context';
import { LevelName } from '@st/page/level';
import { Cycles, Statements } from './statements.tsx';

// `chat`: on a page acting on a chat, what names the chat tab its chat's levels are, and picks another. Each preset's
// position has a switch, which switches it on or off at the range's top level. `place`: the place of the interface
// (PLACES) the slider is in, which shows the tab's levels and only the presets that state something about its
// settings, on or off; a preset a range end is on shows too, so the handles stay on positions.
export function LevelSlider(props: { chat?: JSX.Element; place?: string }) {
    const { client } = useTab();
    const { t } = useUi();
    const view = client.view<SettingsView>(VIEW);
    const levels = (): PresentLevel[] => {
        const current = view();
        if (!current) return [];
        if (props.place === undefined) return current.levels;
        return current.levels.filter(
            (present) =>
                !isPresetLevel(present.level) ||
                current.touches[present.level]?.includes(props.place ?? '') === true ||
                present.level === current.range.from ||
                present.level === current.range.to,
        );
    };
    const index = (level: Level) => levels().findIndex((present) => present.level === level);
    const from = () => index(view()?.range.from ?? DEFAULT_RANGE.from);
    const to = () => index(view()?.range.to ?? DEFAULT_RANGE.to);
    const move = (which: 'from' | 'to', position: number, input: HTMLInputElement) => {
        const settingsView = view();
        if (!settingsView) return;
        const level = levels()[position]?.level ?? settingsView.range[which];
        let next = { ...settingsView.range, [which]: level };
        if (index(next.from) > index(next.to)) next = { from: next.to, to: next.from };
        void client.send('settings.range', next).then((result) => {
            if (!result.ok) input.value = String(which === 'from' ? from() : to());
        });
    };
    const switchPreset = (present: PresentLevel, input: HTMLInputElement) => {
        const on = input.checked;
        input.checked = present.on === true;
        void client.send('settings.switch', { level: present.level, on });
    };
    return (
        <div class="settings_level_range">
            {props.chat}
            <div class="settings_level_track">
                <input
                    type="range"
                    class="settings_level_from"
                    min={0}
                    max={levels().length - 1}
                    step={1}
                    value={from()}
                    onChange={(event) => move('from', Number(event.currentTarget.value), event.currentTarget)}
                />
                <input
                    type="range"
                    class="settings_level_to"
                    min={0}
                    max={levels().length - 1}
                    step={1}
                    value={to()}
                    onChange={(event) => move('to', Number(event.currentTarget.value), event.currentTarget)}
                />
            </div>
            <div class="settings_level_labels">
                <For each={levels()}>
                    {(present, position) => (
                        <span
                            class={[
                                'settings_level_label',
                                { settings_level_in_range: position() >= from() && position() <= to() },
                            ]}
                            data-level={present.level}
                        >
                            <Show when={isPresetLevel(present.level)}>
                                <input
                                    type="checkbox"
                                    class="settings_level_switch"
                                    checked={present.on === true}
                                    disabled={view()?.range.to === 'default'}
                                    title={t('Read at the top of the range')}
                                    aria-label={`${t('Read at the top of the range')}: ${present.name ?? present.level}`}
                                    onChange={(event) => switchPreset(present, event.currentTarget)}
                                />
                            </Show>
                            <LevelName level={present.level} name={present.name} />
                            <Show when={present.level !== 'default' && (view()?.counts[present.level] ?? 0) > 0}>
                                <small class="settings_level_count">{view()?.counts[present.level]}</small>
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
