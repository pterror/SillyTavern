/** @jsxImportSource @st/kit */
import { Facts, Note, RelativeTime, Section, Show } from '@st/kit';
import type { Child, View } from '@st/kit';
import { useTab } from '@st/page/app';
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { VIEW } from '../protocol.ts';
import type { Counts, Stats, StatsView } from '../protocol.ts';

const SECOND = 1000;

/** A duration as its whole days, hours, minutes and seconds, leaving out the larger units that are zero. */
export function generationTime(ms: number): Text {
    let rest = Math.floor(ms / SECOND);
    const seconds = rest % 60;
    rest = Math.floor(rest / 60);
    const minutes = rest % 60;
    rest = Math.floor(rest / 60);
    const hours = rest % 24;
    const days = Math.floor(rest / 24);
    const parts = [
        days > 0 ? (days === 1 ? text`${days} day` : text`${days} days`) : null,
        hours > 0 ? (hours === 1 ? text`${hours} hour` : text`${hours} hours`) : null,
        minutes > 0 ? (minutes === 1 ? text`${minutes} minute` : text`${minutes} minutes`) : null,
        seconds === 1 ? text`${seconds} second` : text`${seconds} seconds`,
    ].filter((part) => part !== null);
    return parts.reduce((list, part) => text`${list}, ${part}`);
}

function Report(props: { report: Stats }): View {
    const counts = (): Counts => props.report.counts;
    const isAll = () => props.report.of === 'all';
    const since = (): Child => {
        const first = counts().firstChat;
        return first !== null && first > 0 && first < Date.now() ? <RelativeTime at={first} /> : text`Never`;
    };
    const time = (): Text => {
        const spent = generationTime(counts().generationMs);
        const unknown = counts().repliesWithoutTime;
        return unknown > 0 ? text`${spent} (+${unknown} replies without generation time)` : spent;
    };
    const oldStatsFile = () => (props.report.of === 'all' ? props.report.oldStatsFile : null);
    return (
        <Section title={isAll() ? text`User Stats` : text`Character Stats`}>
            <Facts
                facts={[
                    { label: isAll() ? text`Chatting Since` : text`First Interaction`, value: since() },
                    { label: text`Chat Time`, value: time() },
                    { label: text`User Messages`, value: text`${counts().userMessages}` },
                    { label: text`Character Messages`, value: text`${counts().characterMessages}` },
                    { label: text`User Words`, value: text`${counts().userWords}` },
                    { label: text`Character Words`, value: text`${counts().characterWords}` },
                    { label: text`Swipes`, value: text`${counts().swipes}` },
                ]}
            />
            <Show when={oldStatsFile()}>
                {(file) => (
                    <Note
                        text={text`Your stats from before they were counted from your messages are kept in ${file()} in your data folder.`}
                    />
                )}
            </Show>
        </Section>
    );
}

/** The stats the tab's view names: the user's, or a character's. */
export function UsageStats(): View {
    const { client } = useTab();
    const view = client.view<StatsView>(VIEW);
    const shown = (): Stats | null => {
        const current = view();
        return current === undefined || current.of === null ? null : current;
    };
    return <Show when={shown()}>{(report) => <Report report={report()} />}</Show>;
}
