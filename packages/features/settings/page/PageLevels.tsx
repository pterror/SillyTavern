/** @jsxImportSource @st/kit */
import { LevelRange } from '@st/kit';
import type { View } from '@st/kit';
import { text } from '@st/protocol/text';
import { useTab } from '@st/page/app';
import { VIEW } from '../protocol.ts';
import type { PresetLevel, SettingsView } from '../protocol.ts';
import { levelLabel, rangeOfStops, stopIndexOf, stopsOf } from '../sources.ts';
import { sent } from './setting.ts';

/**
 * The levels the page reads and writes: a stop per level and per applied preset. Writes go to the narrower end.
 * The presets with a stop are those about the settings of `place` (an id in PLACES; null: none), and any the range ends on.
 */
export function PageLevels(props: { place: string | null }): View {
    const { client } = useTab();
    const view = client.view<SettingsView>(VIEW);
    const isShown = (preset: PresetLevel) => {
        const current = view();
        return (
            (props.place !== null && current?.touches[preset]?.includes(props.place) === true) ||
            preset === current?.range.from ||
            preset === current?.range.to
        );
    };
    const stops = () => stopsOf(view()?.levels ?? [], isShown);
    const index = (level: string | undefined, fallback: number) => {
        const at = level === undefined ? -1 : stops().findIndex((stop) => stop.present.level === level);
        return at === -1 ? fallback : at;
    };
    const idAt = (at: number) => stops()[Math.max(0, at)]?.present.level ?? 'default';
    const value = (): readonly [string, string] => {
        const range = view()?.range;
        return [
            idAt(range === undefined ? 0 : stopIndexOf(stops(), range.from)),
            idAt(range === undefined ? 0 : stopIndexOf(stops(), range.to)),
        ];
    };
    return (
        <LevelRange
            label={text`Levels`}
            stops={stops().map((stop) => ({
                id: stop.present.level,
                label: levelLabel(stop.present.level, stop.present.level === 'model' ? null : stop.present.name),
            }))}
            value={value()}
            onChange={([from, to]) => {
                const range = rangeOfStops(stops(), view()?.levels ?? [], index(from, 0), index(to, 0));
                return range === null ? undefined : sent(client.send('settings.range', range));
            }}
        />
    );
}
