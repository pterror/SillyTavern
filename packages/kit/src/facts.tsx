import { For } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { TextView, useKit } from './text.tsx';
import { drawChild } from './view.ts';
import type { DateTimeProps, FactsProps, RelativeTimeProps } from './api.ts';

/** Label and value pairs, read not edited: a description list. */
export const Facts = (props: FactsProps): JSX.Element => (
    <dl data-kit="facts">
        <For each={props.facts}>
            {(fact) => (
                <div data-part="fact">
                    <dt>
                        <TextView text={fact.label} />
                    </dt>
                    <dd>{drawChild(fact.value)}</dd>
                </div>
            )}
        </For>
    </dl>
);

// The largest unit a span is at least one of, as a count of seconds.
const UNITS: readonly [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 365 * 24 * 60 * 60],
    ['month', 30 * 24 * 60 * 60],
    ['week', 7 * 24 * 60 * 60],
    ['day', 24 * 60 * 60],
    ['hour', 60 * 60],
    ['minute', 60],
    ['second', 1],
];

/** How long ago (or from now) `at` is, in the largest whole unit, worded by the locale: "3 days ago", "yesterday". */
export function RelativeTime(props: RelativeTimeProps): JSX.Element {
    const kit = useKit();
    const worded = () => {
        const seconds = Math.round((props.at - Date.now()) / 1000);
        const [unit, size] = UNITS.find(([, each]) => Math.abs(seconds) >= each) ?? ['second', 1];
        return new Intl.RelativeTimeFormat(kit.locale, { numeric: 'auto' }).format(Math.trunc(seconds / size), unit);
    };
    return (
        <time data-kit="relative-time" datetime={new Date(props.at).toISOString()}>
            {worded()}
        </time>
    );
}

/** A date and time in the user's date format (`Kit.date`), else the locale's. */
export function DateTime(props: DateTimeProps): JSX.Element {
    const kit = useKit();
    const at = () => new Date(props.at);
    const worded = () =>
        kit.date?.(props.at) ??
        new Intl.DateTimeFormat(kit.locale, { dateStyle: 'medium', timeStyle: 'short' }).format(at());
    return (
        <time data-kit="date-time" datetime={Number.isNaN(at().getTime()) ? undefined : at().toISOString()}>
            {worded()}
        </time>
    );
}
