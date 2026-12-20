/** @jsxImportSource @st/kit */
import { createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import type { Accessor } from 'solid-js';
import {
    Collection,
    Facts,
    For,
    Note,
    Scroll,
    Section,
    Shortcut,
    Show,
    Split,
    Stack,
    TextField,
    focusable,
    useTextMatch,
} from '@st/kit';
import type { Focusable, View } from '@st/kit';
import { useCommands, useTab } from '@st/page/app';
import type { AppCommand } from '@st/page/app';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { PANEL_VIEW, TOPICS } from '../protocol.ts';
import type { PanelView, Topic } from '../protocol.ts';
import { TITLES, formattingLines, overviewLines } from './content.tsx';
import type { HelpLine } from './content.tsx';

/** The Help tab: the topic its view names, a list of the topics, and search across them. */
export function Help(): View {
    const { client } = useTab();
    const panel = client.view<PanelView>(PANEL_VIEW);
    return <Show when={panel()}>{(view) => <Panel topic={view().topic} />}</Show>;
}

type Match = (query: string, ...texts: readonly (Text | Data)[]) => boolean;

/** Listed registry commands, as they change; unsubscribes when the calling owner is cleaned up. */
function listedCommands(): Accessor<readonly AppCommand[]> {
    const commands = useCommands();
    const listed = () => commands.all().filter((command) => !command.hidden);
    const [all, setAll] = createSignal(listed());
    onCleanup(commands.watch(() => setAll(listed())));
    return all;
}

type HotkeyGroup = { readonly category: Data; readonly commands: readonly AppCommand[] };

/** Bound commands `query` finds in their label, category or bindings, by category in first-seen order. */
function hotkeysMatching(commands: readonly AppCommand[], query: string, match: Match): HotkeyGroup[] {
    const groups = new Map<string, AppCommand[]>();
    for (const command of commands) {
        if (command.bindings.length === 0) continue;
        const keys = command.bindings.map((binding) => binding.text);
        if (!match(query, command.label, command.category, ...keys)) continue;
        const group = groups.get(command.category) ?? [];
        group.push(command);
        groups.set(command.category, group);
    }
    return [...groups].map(([category, listed]) => ({ category: category as Data, commands: listed }));
}

function Hotkeys(props: { groups: readonly HotkeyGroup[] }): View {
    return (
        <Stack>
            <For each={props.groups}>
                {(group) => (
                    <Section title={text`${group.category}`}>
                        <Facts
                            facts={group.commands.map((command) => ({
                                label: text`${command.label}`,
                                value: <Shortcut bindings={command.bindings.map((binding) => binding.parts)} />,
                            }))}
                        />
                    </Section>
                )}
            </For>
        </Stack>
    );
}

const Lines = (props: { lines: readonly HelpLine[] }): View => (
    <Stack>
        <For each={props.lines}>{(line) => line.body()}</For>
    </Stack>
);

function Panel(props: { topic: Topic }): View {
    const { client, active } = useTab();
    const commands = useCommands();
    const match = useTextMatch();
    const listed = listedCommands();
    const search = focusable();
    const sections = Object.fromEntries(TOPICS.map((topic) => [topic, focusable()])) as Record<Topic, Focusable>;
    const [navOpen, setNavOpen] = createSignal(false);
    // Client-only: search filters the loaded panel without a server round trip.
    const [typed, setTyped] = createSignal('');
    createEffect(
        () => props.topic,
        () => {
            setTyped('');
        },
        { defer: true },
    );
    const query = () => typed().trim();
    const searching = () => query() !== '';
    const show = (next: Topic) => {
        setTyped('');
        void client.send('help.setTopic', { topic: next });
    };
    const overview = overviewLines(show);
    const formatting = formattingLines();
    const linesOf = (topic: Exclude<Topic, 'hotkeys'>) => (topic === 'overview' ? overview : formatting);
    const found = createMemo(() => ({
        overview: overview.filter((line) => match(query(), ...line.words)),
        format: formatting.filter((line) => match(query(), ...line.words)),
        hotkeys: hotkeysMatching(listed(), query(), match),
    }));
    const countOf = (topic: Topic): number =>
        topic === 'hotkeys'
            ? found().hotkeys.reduce((sum, group) => sum + group.commands.length, 0)
            : found()[topic].length;
    const shownTopics = () => (searching() ? TOPICS.filter((topic) => countOf(topic) > 0) : TOPICS);
    const pick = (next: Topic) => {
        setNavOpen(false);
        if (searching()) sections[next].focus();
        else show(next);
    };

    // Registered after drawing, as the registry tells its watchers, which may write their own state; the effect's
    // cleanup removes it.
    createEffect(
        () => active,
        (when) =>
            commands.register([
                {
                    id: 'help.search',
                    label: text`Search help`,
                    category: text`Help`,
                    keys: ['ctrl+f'],
                    typing: true,
                    when,
                    run: () => search.focus(),
                },
            ]),
    );

    const topicBody = (topic: Topic, lines: () => readonly HelpLine[] | null): View =>
        topic === 'hotkeys' ? (
            <Hotkeys groups={found().hotkeys} />
        ) : (
            <Stack>
                {topic === 'overview' ? text`Choose a topic:` : text`Text formatting commands:`}
                <Lines lines={lines() ?? linesOf(topic)} />
            </Stack>
        );

    return (
        <Split
            narrow={navOpen() ? 'list' : 'detail'}
            backLabel={text`Help topics`}
            onBack={() => {
                setNavOpen(true);
            }}
            list={
                <Stack>
                    <TextField
                        kind="search"
                        label={text`Search all help`}
                        placeholder={text`Search all help`}
                        value={typed()}
                        focus={search}
                        onChange={(next) => {
                            setTyped(next);
                        }}
                    />
                    <Collection
                        label={text`Help topics`}
                        items={shownTopics()}
                        item={(id) => ({
                            title: TITLES[id as Topic],
                            ...(searching() ? { meta: text`${countOf(id as Topic)}` } : {}),
                        })}
                        selected={searching() ? null : props.topic}
                        onSelect={(id) => pick(id as Topic)}
                    />
                </Stack>
            }
            detail={
                <Scroll resetOn={`${props.topic}\n${query()}`}>
                    <Show
                        when={searching()}
                        fallback={<Section title={TITLES[props.topic]}>{topicBody(props.topic, () => null)}</Section>}
                    >
                        <Section title={text`Search results`}>
                            <For each={shownTopics()}>
                                {(topic) => (
                                    <Section title={TITLES[topic]} focus={sections[topic]}>
                                        {topic === 'hotkeys' ? (
                                            <Hotkeys groups={found().hotkeys} />
                                        ) : (
                                            <Lines lines={found()[topic]} />
                                        )}
                                    </Section>
                                )}
                            </For>
                            <Show when={shownTopics().length === 0}>
                                <Note text={text`No results.`} />
                            </Show>
                        </Section>
                    </Show>
                </Scroll>
            }
        />
    );
}
