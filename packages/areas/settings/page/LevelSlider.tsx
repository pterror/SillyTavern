import { For, Show } from 'solid-js';
import { DEFAULT_RANGE, VIEW } from '../protocol.ts';
import type { Level, PresentLevel, SettingsView } from '../protocol.ts';
import { useTab, useUi } from '@st/page/context';

const LABELS: Record<Level, string> = {
    default: 'Default',
    preset: 'Preset',
    user: 'User',
    device: 'This device',
    world: 'World',
    group: 'Group',
    character: 'Character',
    bookmarks: 'Bookmarks',
    chat: 'Chat',
    tab: 'This tab',
};

export function LevelSlider() {
    const { t } = useUi();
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
    const label = (present: PresentLevel) =>
        present.name === null ? t(LABELS[present.level]) : `${t(LABELS[present.level])} (${present.name})`;
    return (
        <div class="settings_level_range">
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
                            {label(present)}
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
