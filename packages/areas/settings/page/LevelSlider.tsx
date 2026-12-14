import { For, Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { DEFAULT_RANGE, VIEW } from '../protocol.ts';
import type { Level, PresentLevel, SettingsView } from '../protocol.ts';
import { useTab } from '@st/page/context';
import { LevelName } from '@st/page/level';

// `chat`: on a page acting on a chat, what names the chat tab its chat's levels are, and picks another.
export function LevelSlider(props: { chat?: JSX.Element }) {
    const { client } = useTab();
    const view = client.view<SettingsView>(VIEW);
    const levels = (): PresentLevel[] => view()?.levels ?? [];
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
                            <LevelName level={present.level} name={present.name} />
                            <Show when={present.level !== 'default' && (view()?.counts[present.level] ?? 0) > 0}>
                                <small class="settings_level_count">{view()?.counts[present.level]}</small>
                            </Show>
                        </span>
                    )}
                </For>
            </div>
        </div>
    );
}
