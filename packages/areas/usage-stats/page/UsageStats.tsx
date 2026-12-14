import { Show } from 'solid-js';
import moment from 'moment';
import { useTab, useUi } from '@st/page/context';
import { VIEW } from '../protocol.ts';
import type { Counts, Stats, StatsOf, StatsView } from '../protocol.ts';

export type OldPage = {
    // The avatar of the character the character panel shows.
    currentCharacter(): string | null;
    failed(message: string): void;
};

export type Buttons = { all: HTMLElement; character: HTMLElement };

// The old page's buttons show the user's stats and those of the character its panel shows. `show`: shows them in the
// page's tab; why it couldn't, or null. Answers how to stop listening.
export function listenToButtons(
    buttons: Buttons,
    old: OldPage,
    show: (of: StatsOf) => Promise<string | null>,
    t: (text: string) => string,
): () => void {
    const shown = (of: StatsOf) =>
        void show(of).then((rejected) => {
            if (rejected !== null) old.failed(t('Couldn’t load stats. Reload the page.'));
        });
    const showAll = () => {
        shown({ of: 'all' });
    };
    const showCharacter = () => {
        const avatar = old.currentCharacter();
        if (avatar !== null) shown({ of: 'character', avatar });
    };
    buttons.all.addEventListener('click', showAll);
    buttons.character.addEventListener('click', showCharacter);
    return () => {
        buttons.all.removeEventListener('click', showAll);
        buttons.character.removeEventListener('click', showCharacter);
    };
}

// The stats, drawn in their page tab: those its session names.
export function UsageStats() {
    const { client } = useTab();
    const view = client.view<StatsView>(VIEW);
    const shown = (): Stats | null => {
        const current = view();
        return current === undefined || current.of === null ? null : current;
    };
    return (
        <section class="usage-stats">
            <Show when={shown()}>{(report) => <Report report={report()} />}</Show>
        </section>
    );
}

export function generationTime(ms: number, t: (text: string) => string): string {
    let rest = Math.floor(ms / 1000);
    const seconds = rest % 60;
    rest = Math.floor(rest / 60);
    const minutes = rest % 60;
    rest = Math.floor(rest / 60);
    const hours = rest % 24;
    const days = Math.floor(rest / 24);
    const unit = (n: number, one: string, other: string) => t(n === 1 ? one : other).replace('${0}', String(n));
    const parts = [
        days > 0 ? unit(days, '${0} day', '${0} days') : null,
        hours > 0 ? unit(hours, '${0} hour', '${0} hours') : null,
        minutes > 0 ? unit(minutes, '${0} minute', '${0} minutes') : null,
        unit(seconds, '${0} second', '${0} seconds'),
    ];
    return parts.filter((part) => part !== null).join(', ');
}

function Block(props: { name: string; value: string | number }) {
    return (
        <div class="rm_stat_block">
            <div class="rm_stat_name">{props.name}:</div>
            <div class="rm_stat_value">{props.value}</div>
        </div>
    );
}

function Report(props: { report: Stats }) {
    const { t } = useUi();
    const counts = (): Counts => props.report.counts;
    const isAll = () => props.report.of === 'all';
    const kind = () => (isAll() ? t('User', 'stats_header_User') : t('Character', 'stats_header_Character'));
    const since = () => {
        const first = counts().firstChat;
        return first !== null && first > 0 && first < Date.now() ? moment(first).fromNow() : t('Never');
    };
    const time = () => {
        const text = generationTime(counts().generationMs, t);
        const unknown = counts().repliesWithoutTime;
        return unknown > 0
            ? `${text} ${t('(+${0} replies without generation time)').replace('${0}', String(unknown))}`
            : text;
    };
    const oldStatsFile = () => (props.report.of === 'all' ? props.report.oldStatsFile : null);
    return (
        <>
            <h3>{t('${0} Stats').replace('${0}', kind())}</h3>
            <Block name={isAll() ? t('Chatting Since') : t('First Interaction')} value={since()} />
            <Block name={t('Chat Time')} value={time()} />
            <Block name={t('User Messages')} value={counts().userMessages} />
            <Block name={t('Character Messages')} value={counts().characterMessages} />
            <Block name={t('User Words')} value={counts().userWords} />
            <Block name={t('Character Words')} value={counts().characterWords} />
            <Block name={t('Swipes')} value={counts().swipes} />
            <Show when={oldStatsFile()}>
                {(file) => (
                    <p>
                        <small>
                            {t(
                                'Your stats from before they were counted from your chats are kept in ${0} in your data folder.',
                            ).replace('${0}', file())}
                        </small>
                    </p>
                )}
            </Show>
        </>
    );
}
