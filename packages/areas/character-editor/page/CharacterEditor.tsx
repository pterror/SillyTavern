import { For, Show, createEffect, createSignal, onCleanup, onSettled } from 'solid-js';
import type { Component } from 'solid-js';
import { TabProvider, useTab, useUi } from '@st/page/context';
import type { Client } from '@st/page/client';
import {
    CARD_VIEW,
    EDITS_VIEW,
    GREETINGS_PART,
    GREETINGS_VIEW,
    IMAGE_VIEW,
    NEW_CHARACTER,
    TEXT_FIELDS,
} from '../protocol.ts';
import type { CardView, EditsView, GreetingsView, ImageView, Part, StepOutcome, TextField } from '../protocol.ts';
import { fieldWriter } from './writer.ts';
import type { FieldWriter } from './writer.ts';
import { FieldBox } from './FieldBox.tsx';
import { Greetings } from './Greetings.tsx';
import { Header } from './Header.tsx';
import { NoteDepth, Original, Talkativeness } from './Values.tsx';
import { WorldLink } from './WorldLink.tsx';
import { cardCounts } from './counts.ts';
import type { Counts } from './counts.ts';
import { NewHeader, newWorldActions } from './NewCharacter.tsx';
import type { OldPage } from './ports.ts';

export type { EditorOptions, FieldEditor, FieldTab, MadeCharacter, NewCharacterPorts, OldPage } from './ports.ts';

// The tags of a character, an input and the list, drawn by the app: a made one's by its avatar, a new one's from its
// ids, which `set` sets.
export type TagsComponents = {
    of: Component<{ avatar: string }>;
    new: Component<{ ids: string[]; set: (ids: string[]) => void }>;
};

// A new character's counts: the server counts a made character's card only.
const NO_COUNTS: Counts = { field: () => null, greeting: () => null, totals: () => null };

type TabSpec = { tab: string; label: string } & (
    | { field: TextField; kind: 'notes' | 'literal'; placeholder: string; find?: true }
    | { field: null }
);

// The field tabs, by the values `char_info/tab` names them by, as the character panel has them.
const TABS: TabSpec[] = [
    {
        tab: 'creatorNotes',
        label: "Creator's Notes",
        field: 'creator_notes',
        kind: 'notes',
        placeholder:
            '(Describe the bot, give use tips, or list the chat models it has been tested on. This will be displayed in the character list.)',
    },
    {
        tab: 'description',
        label: 'Description',
        field: 'description',
        kind: 'notes',
        placeholder: "Describe your character's physical and mental traits here.",
        find: true,
    },
    { tab: 'greeting', label: 'Greetings', field: null },
    {
        tab: 'mainPrompt',
        label: 'System Prompt',
        field: 'system_prompt',
        kind: 'literal',
        placeholder: 'Any contents here will replace the default System Prompt used for this character.',
    },
    {
        tab: 'postHistoryInstructions',
        label: 'Post-History Instructions',
        field: 'post_history_instructions',
        kind: 'literal',
        placeholder: 'Any contents here will replace the default Post-History Instructions used for this character.',
    },
    {
        tab: 'personality',
        label: 'Personality summary',
        field: 'personality',
        kind: 'literal',
        placeholder: '(A brief description of the personality)',
    },
    {
        tab: 'scenario',
        label: 'Scenario',
        field: 'scenario',
        kind: 'literal',
        placeholder: '(Circumstances and context of the interaction)',
    },
    {
        tab: 'characterNote',
        label: "Character's Note",
        field: 'depth_prompt',
        kind: 'literal',
        placeholder: '(Text to be inserted in-chat @ designated depth and role)',
    },
    {
        tab: 'exampleMessages',
        label: 'Example Messages',
        field: 'mes_example',
        kind: 'literal',
        placeholder: '(Examples of chat dialog. Begin each example with <START> on a new line.)',
        find: true,
    },
];
const DEFAULT_TAB = 'creatorNotes';

// The card's text fields drawn beside the tabs, as the character panel's inputs had them.
const DETAIL_FIELDS: { field: TextField; label: string; placeholder: string }[] = [
    { field: 'creator', label: 'Created by', placeholder: "(Botmaker's name / Contact Info)" },
    {
        field: 'character_version',
        label: 'Character Version',
        placeholder: '(If you want to track character versions)',
    },
];

// This page's own, before the ids of its edits (`fieldWriter`).
const PAGE = Math.random().toString(36).slice(2);

// The character editor: the card of the character the tab edits, its text fields written as they are typed; or of the
// tab's new character, until it is made.
export function CharacterEditor(props: { old: OldPage; tags: TagsComponents }) {
    const { t } = useUi();
    const tab = useTab();
    const card = tab.client.view<CardView>(CARD_VIEW);
    const avatar = () => card()?.card?.avatar;
    return (
        <div class="character-editor-page" data-avatar={avatar()}>
            <Show
                when={card()?.card}
                fallback={<p class="character-editor-empty">{t('This tab edits no character.')}</p>}
            >
                <For each={[avatar()!]}>{(each) => <Editing avatar={each} old={props.old} tags={props.tags} />}</For>
            </Show>
        </div>
    );
}

function Editing(props: { avatar: string; old: OldPage; tags: TagsComponents }) {
    const { t, commands } = useUi();
    const tab = useTab();
    const isNew = props.avatar === NEW_CHARACTER;
    // What the page sends and writes, until each settles: a new character is made from what all of them stored.
    const busy = new Set<Promise<unknown>>();
    const track = (run: Promise<unknown>) => {
        busy.add(run);
        void run.finally(() => busy.delete(run));
    };
    const settled = async () => {
        while (busy.size > 0) await Promise.allSettled([...busy]);
    };
    const client: Client = {
        ...tab.client,
        send: (type, payload, file) => {
            const sent = tab.client.send(type, payload, file);
            track(sent);
            return sent;
        },
    };
    const card = client.view<CardView>(CARD_VIEW);
    const edits = client.view<EditsView>(EDITS_VIEW);
    const greetings = client.view<GreetingsView>(GREETINGS_VIEW);
    const fieldTab = props.old.fieldTab(tab.session());
    const [shown, setShown] = createSignal(DEFAULT_TAB);
    // The tabs shown since the page was drawn: their editors are kept, with their caret and scroll.
    const [visited, setVisited] = createSignal(new Set<string>());
    // The element of a part (`data-field`) focus was last in, which choosing a tab forgets.
    const [lastIn, setLastIn] = createSignal<HTMLElement | null>(null);
    const show = (value: unknown) => {
        const next = TABS.some((each) => each.tab === value) ? (value as string) : DEFAULT_TAB;
        setShown(next);
        setVisited((before) => (before.has(next) ? before : new Set([...before, next])));
    };
    onSettled(() => {
        void fieldTab.refresh().then(() => show(fieldTab.get()));
        return fieldTab.watch(show);
    });
    const choose = (value: string) => {
        setLastIn(null);
        show(value);
        fieldTab.set(value);
    };

    if (!isNew) onCleanup(props.old.hold(props.avatar));
    const counts = isNew
        ? NO_COUNTS
        : cardCounts(props.avatar, props.old.cardCounts, () => [
              card()?.card?.name,
              ...TEXT_FIELDS.map((field) => card()?.card?.text[field]),
              greetings()
                  ?.greetings?.list.map((each) => each.text)
                  .join('\u0000'),
          ]);

    const writers = new Map<TextField, FieldWriter>();
    for (const field of TEXT_FIELDS) {
        const writer = fieldWriter({
            page: PAGE,
            read: () => {
                const now = card()?.card;
                return now ? { text: now.text[field], includes: edits()?.includes[field] } : null;
            },
            send: (payload) => client.send('characterEditor.write', { field, ...payload }),
            failed: (error) => {
                props.old.failed(error);
            },
            track,
        });
        writers.set(field, writer);
        createEffect(
            () => [card()?.card?.text[field], edits()?.includes[field]],
            () => writer.heard(),
        );
    }

    // Undo and redo act on one part, as a text field's own do: the one holding focus, else the one focus was last in
    // while it is shown, else the shown tab's field. Each element of a part is marked with it (`data-field`).
    let root: HTMLDivElement | undefined;
    const partOf = (element: Element | null) => element?.closest<HTMLElement>('[data-field]') ?? null;
    const shownField = (): Part | null => TABS.find((each) => each.tab === shown())?.field ?? null;
    const lastPart = () => {
        const last = lastIn();
        return last?.isConnected === true && last.closest('[hidden]') === null ? (last.dataset['field'] as Part) : null;
    };
    const part = (): Part | null =>
        (partOf(document.activeElement)?.dataset['field'] as Part | undefined) ?? lastPart() ?? shownField();
    // The list of greetings undone or redone: the greeting its pager is to show.
    const [reveal, setReveal] = createSignal<number | null>(null);
    // A part with nothing to undo or redo is left as it is, as a text field's own undo leaves it.
    const step = (which: 'undo' | 'redo') => {
        const field = part();
        if (field === null || !(edits()?.[which] ?? []).includes(field)) return;
        void client.send(`characterEditor.${which}`, { field }).then((result) => {
            if (!result.ok) props.old.failed(result.error);
            else if (field === GREETINGS_PART) {
                const outcome = result.outcome as StepOutcome;
                if (outcome) setReveal(outcome.show);
            }
        });
    };
    const undo = () => {
        step('undo');
    };
    const redo = () => {
        step('redo');
    };
    const can = (which: 'undo' | 'redo') => {
        const field = lastPart() ?? shownField();
        return field !== null && (edits()?.[which] ?? []).includes(field);
    };
    // A field's editor takes the keys as its tools (`editor.undo`, `editor.redo`); these are for the rest of the page's
    // parts, such as the greetings' pager. Elsewhere (the tags' input) the keys are the browser's.
    const outsideEditor = () => {
        const active = document.activeElement;
        if (!tab.active() || !root || !active || !root.contains(active) || active.closest('.cm-editor')) return false;
        return partOf(active) !== null;
    };
    onCleanup(
        commands.register([
            {
                id: 'characterEditor.undo',
                label: t('Undo the last change to the field'),
                category: t('Character'),
                icon: 'fa-rotate-left',
                keys: ['$mod+z'],
                typing: true,
                when: outsideEditor,
                run: undo,
            },
            {
                id: 'characterEditor.redo',
                label: t('Redo the last change to the field undone'),
                category: t('Character'),
                icon: 'fa-rotate-right',
                keys: ['$mod+shift+z', 'ctrl+y'],
                typing: true,
                when: outsideEditor,
                run: redo,
            },
        ]),
    );

    const image = client.view<ImageView>(IMAGE_VIEW);
    const [creating, setCreating] = createSignal(false);
    // Makes the character of what the page stored, then the tab edits it and its chat opens.
    const create = async () => {
        if (creating()) return;
        setCreating(true);
        try {
            await settled();
            const now = card()?.card;
            const list = greetings()?.greetings;
            if (!now?.new || !list) return;
            const defaultAt = list.list.findIndex((each) => each.id === list.defaultId);
            const avatar = await props.old.newCharacter.create({
                name: now.name,
                fav: now.fav,
                world: now.world,
                text: now.text,
                values: now.values,
                greetings: list.list.map((each) => each.text),
                defaultAt: defaultAt < 0 ? null : defaultAt,
                image: image()?.image ?? null,
                ...now.new,
            });
            if (avatar === null) return;
            const opened = await tab.client.send('characterEditor.open', { character: avatar });
            if (!opened.ok) props.old.failed(opened.error);
            await props.old.newCharacter.openChat(avatar);
        } finally {
            setCreating(false);
        }
    };
    const setTags = (ids: string[]) => {
        void client.send('characterEditor.newParts', { tags: ids }).then((result) => {
            if (!result.ok) props.old.failed(result.error);
        });
    };

    return (
        <TabProvider value={{ ...tab, client }}>
            <div
                class="character-editor"
                ref={(element: HTMLDivElement) => {
                    root = element;
                }}
                onFocusIn={(event) => {
                    const now = partOf(event.target instanceof Element ? event.target : null);
                    if (now) setLastIn(now);
                }}
            >
                <Show
                    when={isNew}
                    fallback={
                        <Header
                            avatar={props.avatar}
                            actions={props.old.actions}
                            totals={counts.totals()}
                            // As the old character panel warned (`RA_CountCharTokens` of public/scripts/RossAscends-mods.js).
                            warnAt={Math.max(props.old.contextSize() / 2, 1024)}
                            undo={undo}
                            redo={redo}
                            can={can}
                        />
                    }
                >
                    <NewHeader
                        old={props.old}
                        undo={undo}
                        redo={redo}
                        can={can}
                        create={() => void create()}
                        creating={creating()}
                    />
                </Show>
                <Show when={isNew} fallback={<props.tags.of avatar={props.avatar} />}>
                    <props.tags.new ids={card()?.card?.new?.tags ?? []} set={setTags} />
                </Show>
                <details class="character-editor-details">
                    <summary>{t('Creator, version and talkativeness')}</summary>
                    <div class="character-editor-details-body">
                        <For each={DETAIL_FIELDS}>
                            {(each) => (
                                <div class="character-editor-detail" data-field={each.field}>
                                    <span class="character-editor-detail-label">{t(each.label)}</span>
                                    <FieldBox
                                        avatar={props.avatar}
                                        kind="literal"
                                        label={t(each.label)}
                                        placeholder={t(each.placeholder)}
                                        writer={writers.get(each.field)!}
                                        old={props.old}
                                        undo={undo}
                                        redo={redo}
                                    />
                                </div>
                            )}
                        </For>
                        <Talkativeness old={props.old} />
                    </div>
                </details>
                <WorldLink
                    avatar={props.avatar}
                    actions={isNew ? newWorldActions(client, props.old) : props.old.actions}
                />
                <div class="character-editor-tabs tab-container" role="tablist" aria-label={t('Fields')}>
                    <For each={TABS}>
                        {(each) => (
                            <button
                                type="button"
                                role="tab"
                                class={[
                                    'character-editor-tab tab-title',
                                    {
                                        dimmed:
                                            each.field === null
                                                ? (greetings()?.greetings?.list.length ?? 0) === 0
                                                : (card()?.card?.text[each.field] ?? '') === '',
                                    },
                                ]}
                                data-tab={each.tab}
                                aria-selected={shown() === each.tab ? 'true' : 'false'}
                                onClick={() => choose(each.tab)}
                            >
                                {t(each.label)}
                            </button>
                        )}
                    </For>
                </div>
                <For each={TABS}>
                    {(each) => (
                        <div
                            class="character-editor-panel"
                            role="tabpanel"
                            data-tab={each.tab}
                            data-field={each.field ?? undefined}
                            hidden={shown() !== each.tab}
                        >
                            {each.field === null ? (
                                <Show when={visited().has(each.tab)}>
                                    <Greetings
                                        avatar={props.avatar}
                                        count={counts.greeting}
                                        name={card()?.card?.name ?? ''}
                                        page={PAGE}
                                        old={props.old}
                                        reveal={reveal()}
                                        revealed={() => setReveal(null)}
                                        undo={undo}
                                        redo={redo}
                                        track={track}
                                    />
                                </Show>
                            ) : (
                                <>
                                    <Show
                                        when={
                                            each.field === 'system_prompt' || each.field === 'post_history_instructions'
                                        }
                                    >
                                        <Original field={each.field} old={props.old} />
                                    </Show>
                                    <Show when={counts.field(each.field) !== null}>
                                        <small class="character-editor-count">
                                            {t('~${0} tokens').replace('${0}', String(counts.field(each.field)))}
                                        </small>
                                    </Show>
                                    <Show when={visited().has(each.tab)}>
                                        <FieldBox
                                            avatar={props.avatar}
                                            kind={each.kind}
                                            label={t(each.label)}
                                            placeholder={t(each.placeholder)}
                                            find={each.find === true}
                                            writer={writers.get(each.field)!}
                                            old={props.old}
                                            undo={undo}
                                            redo={redo}
                                        />
                                        <Show when={each.field === 'depth_prompt'}>
                                            <NoteDepth old={props.old} />
                                        </Show>
                                    </Show>
                                </>
                            )}
                        </div>
                    )}
                </For>
            </div>
        </TabProvider>
    );
}
