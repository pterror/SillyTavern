import { For, Show, createEffect, createSignal, onCleanup, onSettled } from 'solid-js';
import { useTab, useUi } from '@st/page/context';
import { CARD_VIEW, EDITS_VIEW } from '../protocol.ts';
import type { CardView, EditsView, Field, TextField } from '../protocol.ts';
import { fieldWriter } from './writer.ts';
import type { FieldWriter } from './writer.ts';
import { FieldBox } from './FieldBox.tsx';
import { Greetings } from './Greetings.tsx';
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

// This page's own, before the ids of its edits (`fieldWriter`).
const PAGE = Math.random().toString(36).slice(2);

// The character editor: the card of the character the tab edits, its text fields written as they are typed.
export function CharacterEditor(props: { old: OldPage }) {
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
                <For each={[avatar()!]}>{(each) => <Editing avatar={each} old={props.old} />}</For>
            </Show>
        </div>
    );
}

function Editing(props: { avatar: string; old: OldPage }) {
    const { t, commands } = useUi();
    const tab = useTab();
    const client = tab.client;
    const card = client.view<CardView>(CARD_VIEW);
    const edits = client.view<EditsView>(EDITS_VIEW);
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

    const writers = new Map<TextField, FieldWriter>();
    for (const { field } of TABS) {
        if (field === null) continue;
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
            <header class="character-editor-header">
                <img
                    class="character-editor-avatar"
                    src={`/thumbnail?type=avatar&file=${encodeURIComponent(props.avatar)}`}
                    alt=""
                />
                <h2 class="character-editor-name">{card()?.card?.name}</h2>
                <button
                    type="button"
                    class="menu_button fa-solid fa-rotate-left character-editor-undo"
                    title={t('Undo')}
                    aria-label={t('Undo')}
                    disabled={!can('undo')}
                    onClick={undo}
                />
                <button
                    type="button"
                    class="menu_button fa-solid fa-rotate-right character-editor-redo"
                    title={t('Redo')}
                    aria-label={t('Redo')}
                    disabled={!can('redo')}
                    onClick={redo}
                />
            </header>
            <div class="character-editor-tabs tab-container" role="tablist" aria-label={t('Fields')}>
                <For each={TABS}>
                    {(each) => (
                        <button
                            type="button"
                            role="tab"
                            class={[
                                'character-editor-tab tab-title',
                                { dimmed: each.field !== null && (card()?.card?.text[each.field] ?? '') === '' },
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
                                    name={card()?.card?.name ?? ''}
                                    page={PAGE}
                                    old={props.old}
                                    undo={undo}
                                    redo={redo}
                                />
                            </Show>
                        ) : (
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
                            </Show>
                        )}
                    </div>
                )}
            </For>
        </div>
    );
}
