import { For, Show, createEffect, createSignal, onCleanup, onSettled } from 'solid-js';
import type { Component } from 'solid-js';
import { useTab, useUi } from '@st/page/context';
import { CARD_VIEW, EDITS_VIEW, GREETINGS_VIEW, TEXT_FIELDS } from '../protocol.ts';
import type { CardView, EditsView, Field, GreetingsView, TextField } from '../protocol.ts';
import { fieldWriter } from './writer.ts';
import type { FieldWriter } from './writer.ts';
import { FieldBox } from './FieldBox.tsx';
import { Greetings } from './Greetings.tsx';
import { Header } from './Header.tsx';
import { NoteDepth, Original, Talkativeness } from './Values.tsx';
import { WorldLink } from './WorldLink.tsx';
import { cardCounts } from './counts.ts';
import type { OldPage } from './ports.ts';

export type { EditorOptions, FieldEditor, FieldTab, OldPage } from './ports.ts';

// Ctrl+Z and Ctrl+Shift+Z undo and redo the tab's newest step of any field ('tab'), or the newest of the field shown
// ('field'). Which one is still to be settled.
const UNDO_SCOPE: 'tab' | 'field' = 'tab';

type TabSpec = { tab: string; label: string } & (
    | { field: TextField; kind: 'notes' | 'literal'; placeholder: string }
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

// The character editor: the card of the character the tab edits, its text fields written as they are typed.
// `tags`: the character's tags, an input and the list, drawn by the app.
export function CharacterEditor(props: { old: OldPage; tags: Component<{ avatar: string }> }) {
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

function Editing(props: { avatar: string; old: OldPage; tags: Component<{ avatar: string }> }) {
    const { t, commands } = useUi();
    const tab = useTab();
    const client = tab.client;
    const card = client.view<CardView>(CARD_VIEW);
    const edits = client.view<EditsView>(EDITS_VIEW);
    const greetings = client.view<GreetingsView>(GREETINGS_VIEW);
    const fieldTab = props.old.fieldTab(tab.session());
    const [shown, setShown] = createSignal(DEFAULT_TAB);
    // The tabs shown since the page was drawn: their editors are kept, with their caret and scroll.
    const [visited, setVisited] = createSignal(new Set<string>());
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
        show(value);
        fieldTab.set(value);
    };

    onCleanup(props.old.hold(props.avatar));
    const counts = cardCounts(props.avatar, props.old.cardCounts, () => [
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
        });
        writers.set(field, writer);
        createEffect(
            () => [card()?.card?.text[field], edits()?.includes[field]],
            () => writer.heard(),
        );
    }

    let root: HTMLDivElement | undefined;
    const focusedField = (): Field | undefined => {
        const active = document.activeElement;
        const panel = active instanceof Element ? active.closest<HTMLElement>('[data-field]') : null;
        const field = panel?.dataset['field'] ?? TABS.find((each) => each.tab === shown())?.field;
        return (field ?? undefined) as Field | undefined;
    };
    const step = (type: 'characterEditor.undo' | 'characterEditor.redo') => {
        const field = UNDO_SCOPE === 'field' ? focusedField() : undefined;
        void client.send(type, field === undefined ? {} : { field }).then((result) => {
            if (!result.ok) props.old.failed(result.error);
        });
    };
    const undo = () => {
        step('characterEditor.undo');
    };
    const redo = () => {
        step('characterEditor.redo');
    };
    const can = (which: 'undo' | 'redo') => {
        const steps = edits()?.[which] ?? [];
        if (UNDO_SCOPE === 'tab') return steps.length > 0;
        const field = focusedField();
        return field !== undefined && steps.includes(field);
    };
    // A field's editor takes the keys as its tools (`editor.undo`, `editor.redo`); these are for the rest of the page.
    const outsideEditor = () => {
        const active = document.activeElement;
        return tab.active() && !!root && !!active && root.contains(active) && !active.closest('.cm-editor');
    };
    onCleanup(
        commands.register([
            {
                id: 'characterEditor.undo',
                label: t('Undo the last change to the character'),
                category: t('Character'),
                icon: 'fa-rotate-left',
                keys: ['$mod+z'],
                typing: true,
                when: outsideEditor,
                run: undo,
            },
            {
                id: 'characterEditor.redo',
                label: t('Redo the last change to the character undone'),
                category: t('Character'),
                icon: 'fa-rotate-right',
                keys: ['$mod+shift+z', 'ctrl+y'],
                typing: true,
                when: outsideEditor,
                run: redo,
            },
        ]),
    );

    return (
        <div
            class="character-editor"
            ref={(element: HTMLDivElement) => {
                root = element;
            }}
        >
            <Header
                avatar={props.avatar}
                actions={props.old.actions}
                totals={counts.totals()}
                undo={undo}
                redo={redo}
                can={can}
            />
            <props.tags avatar={props.avatar} />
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
            <WorldLink avatar={props.avatar} actions={props.old.actions} />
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
                                    undo={undo}
                                    redo={redo}
                                />
                            </Show>
                        ) : (
                            <>
                                <Show
                                    when={each.field === 'system_prompt' || each.field === 'post_history_instructions'}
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
    );
}
