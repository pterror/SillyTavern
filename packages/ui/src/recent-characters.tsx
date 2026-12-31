import { For, Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import type { Where } from '@st/kit';
import { Avatar } from '@st/kit';
import { toElement, viewOf, whereOf } from '@st/kit/host';
import type { Client } from '@st/page/client';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { SIDEBAR_VIEW } from '@st/recent-history/protocol';
import type { RecentCharacter, RecentLine, SidebarView } from '@st/recent-history/protocol';

const MINUTE = 60_000;
const UNITS: readonly [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 365 * 24 * 60 * MINUTE],
    ['month', 30 * 24 * 60 * MINUTE],
    ['week', 7 * 24 * 60 * MINUTE],
    ['day', 24 * 60 * MINUTE],
    ['hour', 60 * MINUTE],
    ['minute', MINUTE],
];

/**
 * The sidebar's recent characters, and under the one the user is with their latest lines. `present`: who is in the
 * messages the user was at last, null for none: then the one before stays. `collapsed`: only the pictures.
 */
export function RecentCharacters(props: {
    home: Client;
    present: () => readonly string[] | null;
    collapsed: boolean;
    animated: () => boolean;
    locale: string;
    goLast: (character: string, where: Where) => void;
    goLine: (line: RecentLine, where: Where) => void;
    t: (text: Text) => string;
}) {
    const view = props.home.view<SidebarView>(SIDEBAR_VIEW);
    // In a group, the open one stays open while present, so that the list doesn't move with each reply.
    const beside = createMemo<string | null>((before) => {
        const present = props.present();
        if (present === null || present.length === 0) return before ?? null;
        return before != null && present.includes(before) ? before : present[0]!;
    });
    createEffect(
        () => (props.collapsed ? null : beside()),
        (character) => void props.home.send('recentHistory.beside', { character }),
    );
    const [now, setNow] = createSignal(Date.now());
    // oxlint-disable-next-line no-restricted-globals -- how long ago a line was depends on the clock, not on the server
    const clock = setInterval(() => setNow(Date.now()), MINUTE);
    onCleanup(() => clearInterval(clock));
    const relative = new Intl.RelativeTimeFormat(props.locale, { numeric: 'auto', style: 'narrow' });
    const exact = new Intl.DateTimeFormat(props.locale, { dateStyle: 'medium', timeStyle: 'short' });
    const ago = (date: number) => {
        const past = Math.max(0, now() - date);
        const unit = UNITS.find(([, size]) => past >= size);
        return unit === undefined
            ? relative.format(0, 'second')
            : relative.format(-Math.floor(past / unit[1]), unit[0]);
    };
    const titleOf = (line: RecentLine) => (line.title === '' ? props.t(text`Nothing written yet`) : line.title);
    const tooltipOf = (line: RecentLine) =>
        line.date === null ? titleOf(line) : `${titleOf(line)}\n${exact.format(line.date)}`;
    const Line = (each: { line: RecentLine }) => (
        <button
            type="button"
            class="rail-line"
            title={tooltipOf(each.line)}
            onClick={(event) => props.goLine(each.line, whereOf(event))}
            onAuxClick={(event) => {
                if (event.button === 1) props.goLine(each.line, 'newTab');
            }}
        >
            <span class="rail-label">{titleOf(each.line)}</span>
            <Show when={each.line.date}>{(date) => <span class="rail-when">{ago(date())}</span>}</Show>
        </button>
    );
    const Character = (each: { character: RecentCharacter }) => {
        const lit = () => beside() === each.character.id;
        return (
            <>
                <button
                    type="button"
                    class={['rail-entry rail-character', { active: lit() }]}
                    aria-label={each.character.name}
                    data-character-card={each.character.id}
                    aria-current={lit() ? 'true' : undefined}
                    onClick={(event) => props.goLast(each.character.id, whereOf(event))}
                    onAuxClick={(event) => {
                        if (event.button === 1) props.goLast(each.character.id, 'newTab');
                    }}
                >
                    <span class="rail-picture" aria-hidden="true">
                        {toElement(
                            viewOf(Avatar, {
                                label: text`${each.character.name}`,
                                get of() {
                                    return each.character.picture;
                                },
                                get animated() {
                                    return props.animated();
                                },
                            }),
                        )}
                    </span>
                    <span class="rail-label">{each.character.name}</span>
                </button>
                <Show when={!props.collapsed && lit() && view()?.character === each.character.id}>
                    <div class="rail-lines">
                        <For each={view()?.lines ?? []} keyed={(line) => line.at ?? line.history}>
                            {(line) => <Line line={line()} />}
                        </For>
                    </div>
                </Show>
            </>
        );
    };
    return (
        <Show when={(view()?.characters.length ?? 0) > 0}>
            <div class="rail-recent" role="group" aria-label={props.t(text`Recent Characters`)}>
                <For each={view()?.characters ?? []} keyed={(character) => character.id}>
                    {(character) => <Character character={character()} />}
                </For>
            </div>
        </Show>
    );
}
