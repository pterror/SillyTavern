import { elementSetup } from '@st/page/element';
import { Portal } from '@solidjs/web';
import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import type { Accessor } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { displayedBindings } from '@st/page/commands';
import type { Command } from '@st/page/commands';
import { useUi } from '@st/page/context';
import { PANEL_VIEW, TOPICS } from '../protocol.ts';
import type { PanelView, Topic } from '../protocol.ts';
import { Formatting, Overview, TITLES, said, overviewLines, formattingLines, matchingLines } from './content.tsx';
import { Entries, matchingEntries } from './Entries.tsx';
import type { HelpEntry } from './Entries.tsx';
import type { T } from './content.tsx';

/** The lists the old page holds: its slash commands and its macros. */
export type Browser = 'slash' | 'macros';

export type OldPage = {
    /** Attaches the already rendered layer to the old page's drawer stack. */
    layer(content: HTMLElement): { raise(): void; close(): void };
    /** Plain registry data; Solid renders and filters it. */
    entries(kind: Browser): Promise<HelpEntry[]>;
};

type Open = Extract<PanelView, { open: true }>;

type Handlers = { old: OldPage; onRaise: (raise: (() => void) | null) => void; onClose: () => void };

/** `shown`: from the answer that opened help until the user closes it, whatever the server answers to the close. */
export function Help(props: Handlers & { visible: boolean }) {
    return (
        <Show when={props.visible}>
            <Reader old={props.old} onRaise={props.onRaise} onClose={props.onClose} />
        </Show>
    );
}

function Reader(props: Handlers) {
    const { client } = useUi();
    const panel = client.view<PanelView>(PANEL_VIEW);
    const open = () => {
        const view = panel();
        return view?.open === true ? view : null;
    };
    return (
        <Show when={open() !== null}>
            <Panel view={() => open() as Open} old={props.old} onRaise={props.onRaise} onClose={props.onClose} />
        </Show>
    );
}

type HotkeyGroup = { category: string; hotkeys: { label: string; bindings: readonly (readonly string[])[] }[] };

/** The registry's commands not hidden, as of its last change; heard until the calling owner is cleaned up */
function registeredCommands(): Accessor<readonly Command[]> {
    const { commands } = useUi();
    const listed = () => commands.all().filter((command) => command.hidden !== true);
    const [all, setAll] = createSignal(listed());
    onCleanup(commands.watch(() => setAll(listed())));
    return all;
}

/**
 * The commands with a binding whose label, category or keys as shown hold `query` (ignoring case), grouped by
 * category in the order each first appears; every one with a binding for an empty query.
 */
function hotkeysMatching(commands: readonly Command[], query: string): HotkeyGroup[] {
    const needle = query.trim().toLowerCase();
    const groups = new Map<string, HotkeyGroup>();
    for (const command of commands) {
        const bindings = displayedBindings(command);
        if (bindings.length === 0) continue;
        const keys = bindings.map((parts) => parts.join('+'));
        if (needle !== '' && ![command.label, command.category, ...keys].join(' ').toLowerCase().includes(needle))
            continue;
        let group = groups.get(command.category);
        if (!group) {
            group = { category: command.category, hotkeys: [] };
            groups.set(command.category, group);
        }
        group.hotkeys.push({ label: command.label, bindings });
    }
    return [...groups.values()];
}

function HotkeyList(props: { query: string }) {
    const commands = registeredCommands();
    return (
        <div class="hotkeyList">
            <For each={hotkeysMatching(commands(), props.query)}>
                {(group) => (
                    <div class="hotkeyGroup">
                        <div class="hotkeyGroupTitle">{group.category}</div>
                        <ul>
                            <For each={group.hotkeys}>
                                {(hotkey) => (
                                    <li class="hotkeyItem">
                                        <span class="hotkeyKeys">
                                            <For each={hotkey.bindings}>
                                                {(parts) => (
                                                    <span>
                                                        <For each={parts}>{(part) => <kbd>{part}</kbd>}</For>
                                                    </span>
                                                )}
                                            </For>
                                        </span>
                                        <span class="hotkeyLabel">{hotkey.label}</span>
                                    </li>
                                )}
                            </For>
                        </ul>
                    </div>
                )}
            </For>
        </div>
    );
}

type Catalogue = (kind: Browser) => HelpEntry[] | null | undefined;
function createCatalogue(old: OldPage): Catalogue {
    const lists = new Map<Browser, Accessor<HelpEntry[] | null | undefined>>();
    let alive = true;
    onCleanup(() => {
        alive = false;
    });
    return (kind) => {
        let kindRows = lists.get(kind);
        if (!kindRows) {
            const [rows, setRows] = createSignal<HelpEntry[] | null>();
            kindRows = rows;
            lists.set(kind, kindRows);
            void old
                .entries(kind)
                .then((helpRows) => {
                    if (alive) setRows(helpRows);
                })
                .catch(() => {
                    if (alive) setRows(null);
                });
        }
        return kindRows();
    };
}

type Found = { topic: Topic; element: JSX.Element; count: Accessor<number | null> };

/** A topic in the side menu; `count` while searching: how many of its lines match. */
type Listed = { topic: Topic; count?: number };

const EVERY_TOPIC: Listed[] = TOPICS.map((topic) => ({ topic }));

function Panel(props: Handlers & { view: Accessor<Open> }) {
    const { client, commands, focusActions, t } = useUi();
    const catalogue = createCatalogue(props.old);
    const [navOpen, setNavOpen] = createSignal(false);
    // The page's own: a search filters what the panel holds, asking the server nothing.
    const [typed, setTyped] = createSignal('');

    const topic = () => props.view().topic;
    createEffect(
        topic,
        () => {
            setTyped('');
        },
        { defer: true },
    );
    const query = () => typed().trim();
    const searching = createMemo(() => query() !== '');
    const show = (next: Topic) => {
        setTyped('');
        void client.send('help.setTopic', { topic: next });
    };

    let content: HTMLDivElement | undefined;
    let searchField: HTMLInputElement | undefined;
    createEffect(
        () => [topic(), query()] as const,
        () => {
            if (content) content.scrollTop = 0;
        },
    );

    const found = createMemo(() => (searching() ? search(t, query, catalogue, show) : null));
    const settled = () => found()?.every((f) => f.count() !== null) === true;
    const matched = () => (found() ?? []).filter((f) => (f.count() ?? 0) > 0);
    const listed = createMemo<Listed[]>((before) => {
        if (!searching()) return EVERY_TOPIC;
        if (!settled()) return before ?? EVERY_TOPIC;
        return matched().map((f) => ({ topic: f.topic, count: f.count() ?? 0 }));
    });

    const pick = (next: Topic) => {
        setNavOpen(false);
        if (searching()) {
            content?.querySelector(`.helpSection[data-topic="${next}"]`)?.scrollIntoView({ block: 'start' });
            return;
        }
        show(next);
    };
    const activates = (act: () => void) =>
        elementSetup<HTMLElement>((element) => focusActions.attach(element, { activate: act }));

    const TopicItem = (item: { topic: Topic; count?: number }) => (
        <li
            class={['helpTopic', { active: item.count === undefined && item.topic === topic() }]}
            data-topic={item.topic}
            tabindex={0}
            role="button"
            onClick={() => pick(item.topic)}
            ref={activates(() => pick(item.topic))}
        >
            {said(t, TITLES[item.topic])}
            <Show when={item.count !== undefined}>
                <span class="helpTopicCount">{String(item.count)}</span>
            </Show>
        </li>
    );

    const panel = (
        <div class={['helpPanel', { helpNavOpen: navOpen() }]}>
            <div class="helpHeader">
                <div
                    class="helpMenuButton menu_button fa-solid fa-bars"
                    role="button"
                    tabindex={0}
                    title={t('Help topics')}
                    onClick={() => setNavOpen((now) => !now)}
                    ref={activates(() => setNavOpen((now) => !now))}
                />
                <span class="helpHeaderTitle">{searching() ? t('Search results') : said(t, TITLES[topic()])}</span>
            </div>
            <div class="helpMain">
                <nav class="helpNav">
                    <input
                        type="search"
                        ref={(element) => {
                            searchField = element;
                        }}
                        class="helpSearch text_pole"
                        placeholder={t('Search all help')}
                        aria-label={t('Search all help')}
                        value={typed()}
                        onInput={(event) => setTyped(event.currentTarget.value)}
                    />
                    <ul class="helpTopics">
                        <For each={listed()}>{(item) => <TopicItem {...item} />}</For>
                    </ul>
                </nav>
                <div class="helpContent" ref={(el: HTMLDivElement) => (content = el)}>
                    <Show
                        when={found()}
                        fallback={
                            <Show when={topic()} keyed>
                                {(openTopic) => <TopicSection topic={openTopic} catalogue={catalogue} onTopic={show} />}
                            </Show>
                        }
                    >
                        {(results) => (
                            <div>
                                {results().map((f) => f.element)}
                                <Show when={settled() && matched().length === 0}>
                                    <div class="helpNoResults">{t('No results.')}</div>
                                </Show>
                            </div>
                        )}
                    </Show>
                </div>
            </div>
        </div>
    ) as HTMLElement;

    return (
        <Portal mount={document.getElementById('movingDivs') ?? document.body}>
            <div
                class="editorLayer helpLayer"
                ref={elementSetup<HTMLElement>((element) => {
                    const layer = props.old.layer(element);
                    const stop = focusActions.attach(element, { cancel: props.onClose });
                    const stopSearch = commands.register(
                        [
                            {
                                id: 'help.search',
                                label: t('Search help'),
                                category: t('Help'),
                                keys: ['ctrl+f'],
                                typing: true,
                                when: () => element.isConnected,
                                run: () => searchField?.focus(),
                            },
                        ],
                        { everywhere: true },
                    );
                    props.onRaise(() => layer.raise());
                    return () => {
                        stop();
                        stopSearch();
                        props.onRaise(null);
                        layer.close();
                    };
                })}
            >
                <div class="editorLayerBar">
                    <button
                        type="button"
                        class="editorLayerClose menu_button fa-solid fa-xmark"
                        title={t('Close help')}
                        aria-label={t('Close help')}
                        onClick={props.onClose}
                    />
                </div>
                <div class="editorLayerBody">{panel}</div>
            </div>
        </Portal>
    );
}

function TopicSection(props: { topic: Topic; catalogue: Catalogue; onTopic: (topic: Topic) => void }) {
    const { t } = useUi();
    const kind = () => (props.topic === 'slash' ? 'slash' : 'macros');
    return (
        <div class="helpSection" data-topic={props.topic}>
            <Switch>
                <Match when={props.topic === 'overview'}>
                    <Overview t={t} onTopic={props.onTopic} />
                </Match>
                <Match when={props.topic === 'format'}>
                    <Formatting t={t} />
                </Match>
                <Match when={props.topic === 'hotkeys'}>
                    <HotkeyList query="" />
                </Match>
                <Match when={props.topic === 'slash' || props.topic === 'macros'}>
                    <Show
                        when={props.catalogue(kind())}
                        fallback={props.catalogue(kind()) === null ? t('Couldn’t load this topic.') : t('Loading…')}
                    >
                        {(rows) => <Entries kind={kind()} rows={rows()} />}
                    </Show>
                </Match>
            </Switch>
        </div>
    );
}

/** Every topic's part matching the query, each with how many of its lines match: null until known. */
function search(t: T, query: Accessor<string>, catalogue: Catalogue, onTopic: (topic: Topic) => void): Found[] {
    const section = (topic: Topic, count: Accessor<number | null>, body: () => JSX.Element) => (
        <div class="helpSection" data-topic={topic} hidden={(count() ?? 0) === 0}>
            <h3 class="helpSectionTitle">{said(t, TITLES[topic])}</h3>
            {body()}
        </div>
    );
    return TOPICS.map((topic): Found => {
        if (topic === 'overview' || topic === 'format') {
            const lines = topic === 'overview' ? overviewLines(t, onTopic) : formattingLines(t);
            const matching = createMemo(() => matchingLines(lines, query()));
            const count = () => matching().length;
            return {
                topic,
                count,
                element: section(topic, count, () => (
                    <ul>
                        <For each={matching()}>{(line) => line.body()}</For>
                    </ul>
                )),
            };
        }
        if (topic === 'hotkeys') {
            const commands = registeredCommands();
            const count = () =>
                hotkeysMatching(commands(), query()).reduce((sum, group) => sum + group.hotkeys.length, 0);
            return { topic, count, element: section(topic, count, () => <HotkeyList query={query()} />) };
        }
        const count = createMemo(() => {
            const rows = catalogue(topic);
            return rows === undefined ? null : rows === null ? 0 : matchingEntries(rows, query()).length;
        });
        return {
            topic,
            count,
            element: section(topic, count, () => (
                <Show when={catalogue(topic)}>{(rows) => <Entries kind={topic} rows={rows()} query={query()} />}</Show>
            )),
        };
    });
}
