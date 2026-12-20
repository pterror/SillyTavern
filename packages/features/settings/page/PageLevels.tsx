/** @jsxImportSource @st/kit */
import { LevelRange } from '@st/kit';
import type { View } from '@st/kit';
import { text } from '@st/protocol/text';
import { useTab } from '@st/page/app';
import { VIEW } from '../protocol.ts';
import type { SettingsView } from '../protocol.ts';
import { levelLabel, rangeOfStops, stopIndexOf, stopsOf } from '../sources.ts';
import { sent } from './setting.ts';

/**
 * The levels the page reads and writes: one stop per level that isn't a preset (a preset counts at the stop of the level
 * switching it on). Writes go to the narrower end.
 */
export function PageLevels(): View {
    const { client } = useTab();
    const view = client.view<SettingsView>(VIEW);
    const stops = () => stopsOf(view()?.levels ?? []);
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
                const range = rangeOfStops(stops(), index(from, 0), index(to, 0));
                return range === null ? undefined : sent(client.send('settings.range', range));
            }}
        />
    );
}
