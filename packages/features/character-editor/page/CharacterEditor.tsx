/** @jsxImportSource @st/kit */
import { createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import {
    Edit,
    Field,
    For,
    Note,
    Page,
    Section,
    Show,
    Stack,
    Status,
    Tabs,
    UndoScope,
    UserTextEditor,
    undoScopes,
} from '@st/kit';
import type { TextEdit, View } from '@st/kit';
import { useCommands, useNotices, useTab } from '@st/page/app';
import type { AppClient } from '@st/page/app';
import { RECOVERIES_VIEW } from '@st/protocol';
import { isText, text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { sameValue } from '@st/protocol/voice';
import type { NameValues } from '@st/protocol/voice';
import {
    CARD_VIEW,
    EDITS_VIEW,
    GREETINGS_PART,
    GREETINGS_VIEW,
    NAMES_VIEW,
    NEW_CHARACTER,
    TAB_VIEW,
    TEXT_FIELDS,
    cardVoice,
} from '../protocol.ts';
import type {
    CardTextKind,
    CardView,
    Created,
    EditCanceled,
    EditsView,
    GreetingsView,
    NamesView,
    Part,
    StepOutcome,
    TabView,
    TextField,
} from '../protocol.ts';
import { heldEdit } from '@st/page/held-edit';
import { fieldWriter } from '@st/page/shared-document';
import type { FieldWriter } from '@st/page/shared-document';

import { CardText } from './CardText.tsx';
import type { Editing } from './editing.ts';
import { Greetings } from './Greetings.tsx';
import { Actions, Header } from './Header.tsx';
import { NoteDepth, Original, Talkativeness } from './Values.tsx';
import { WorldLink } from './WorldLink.tsx';
import type { LinkedLorebooks } from './WorldLink.tsx';
import { NO_COUNTS, cardCounts } from './counts.ts';
import { NewActions, NewHeader, newLorebooks, setParts } from './NewCharacter.tsx';
import type { Ports } from './ports.ts';

export type { Ports } from './ports.ts';

// The root's tag input: a stored character's, by id, or a new character's, from tag `ids`, updated via `set`.
export type TagsComponents = {
    of: (props: { character: string }) => View;
    new: (props: {
        ids: readonly string[];
        set: (ids: string[]) => void;
        uses: Readonly<Record<string, boolean>>;
        setUses: (uses: Record<string, boolean>) => void;
    }) => View;
};

type TabSpec = { tab: string; label: Text } & (
    | { field: TextField; kind: Exclude<CardTextKind, 'greeting'>; placeholder: Text; find?: true }
    | { field: null }
);

// Field tabs, keyed by `char_info/tab` values.
const TABS: TabSpec[] = [
    {
        tab: 'creatorNotes',
        label: text`Creator's Notes`,
        field: 'creator_notes',
        kind: 'notes',
        placeholder: text`(Describe the bot, give use tips, or list the chat models it has been tested on.)`,
    },
    {
        tab: 'description',
        label: text`Description`,
        field: 'description',
        kind: 'notes',
        placeholder: text`Describe your character's physical and mental traits here.`,
        find: true,
    },
    { tab: 'greeting', label: text`Greetings`, field: null },
    {
        tab: 'mainPrompt',
        label: text`System Prompt`,
        field: 'system_prompt',
        kind: 'literal',
        placeholder: text`Any contents here will replace the default System Prompt used for this character.`,
    },
    {
        tab: 'postHistoryInstructions',
        label: text`Post-History Instructions`,
        field: 'post_history_instructions',
        kind: 'literal',
        placeholder: text`Any contents here will replace the default Post-History Instructions used for this character.`,
    },
    {
        tab: 'personality',
        label: text`Personality summary`,
        field: 'personality',
        kind: 'literal',
        placeholder: text`(A brief description of the personality)`,
    },
    {
        tab: 'scenario',
        label: text`Scenario`,
        field: 'scenario',
        kind: 'literal',
        placeholder: text`(Circumstances and context of the interaction)`,
    },
    {
        tab: 'characterNote',
        label: text`Character's Note`,
        field: 'depth_prompt',
        kind: 'literal',
        placeholder: text`(Text to be inserted at the designated depth and role)`,
    },
    {
        tab: 'exampleMessages',
        label: text`Example Messages`,
        field: 'mes_example',
        kind: 'literal',
        placeholder: text`(Examples of dialog. Begin each example with <START> on a new line.)`,
        find: true,
    },
];
const DEFAULT_TAB = 'creatorNotes';

// Text fields drawn in the details section.
const DETAIL_FIELDS: { field: TextField; label: Text; placeholder: Text }[] = [
    { field: 'creator', label: text`Created by`, placeholder: text`(Botmaker's name / Contact Info)` },
    {
        field: 'character_version',
        label: text`Character Version`,
        placeholder: text`(If you want to track character versions)`,
    },
];

// Prefix for this page's edit ids (`fieldWriter`'s `page`).
const PAGE = Math.random().toString(36).slice(2);

// Edits the tab's character, or its new character until created. Text fields are saved as they are typed, so that nothing
// typed is lost; until the user is done with one, canceling puts back what it was.
export function CharacterEditor(props: { ports: Ports; tags: TagsComponents }) {
    const tab = useTab();
    const card = tab.client.view<CardView>(CARD_VIEW);
    const character = () => card()?.card?.character;
    return (
        <Show
            when={card()?.card}
            fallback={
                <Page title={text`Character`}>
                    <Note text={text`No character selected.`} />
                </Page>
            }
        >
            <For each={[character()!]}>
                {(each) => <Editor character={each} ports={props.ports} tags={props.tags} />}
            </For>
        </Show>
    );
}

function Editor(props: { character: string; ports: Ports; tags: TagsComponents }) {
    const tab = useTab();
    const notices = useNotices();
    const commands = useCommands();
    const isNew = props.character === NEW_CHARACTER;
    // Pending sends and writes; `create` waits for all of them, since a new character is built from what they stored.
    const busy = new Set<Promise<unknown>>();
    const track = (run: Promise<unknown>) => {
        busy.add(run);
        void run.finally(() => busy.delete(run));
    };
    // Field writers' runs. Undo and redo wait for them: the server undoes the stored typing run, and a write still on
    // its way would land after the undo, rebased onto the undone text. The tab's closing waits too, since it deletes
    // the session the writes go through.
    const writes = new Set<Promise<void>>();
    const writing = (run: Promise<void>) => {
        track(run);
        tab.holdClose(run);
        writes.add(run);
        void run.finally(() => writes.delete(run));
    };
    const settled = async () => {
        while (busy.size > 0) await Promise.allSettled([...busy]);
    };
    const client: AppClient = {
        view: (name) => tab.client.view(name),
        keptView: (name, group, stateOf) => tab.client.keptView(name, group, stateOf),
        send: (type, payload, file) => {
            const sent = tab.client.send(type, payload, file);
            track(sent);
            return sent;
        },
    };
    const card = client.view<CardView>(CARD_VIEW);
    const edits = client.view<EditsView>(EDITS_VIEW);
    const greetings = client.view<GreetingsView>(GREETINGS_VIEW);
    const namesView = client.view<NamesView>(NAMES_VIEW);
    // Read in full, as a view changes in place: each voice gets names that stay as they are.
    const names = createMemo(() => JSON.parse(JSON.stringify(namesView()?.names ?? null)) as NameValues | null, {
        equals: sameValue,
    });
    const [trouble, setTrouble] = createSignal<Text | null>(null);
    const failed = (why: unknown) => setTrouble(isText(why) ? why : text`Something went wrong.`);

    const fieldTab = client.view<TabView>(TAB_VIEW);
    // The field tab chosen here, until the server has it.
    const [chosenTab, setChosenTab] = createSignal<string | null>(null);
    const shown = () => {
        const wanted = chosenTab() ?? fieldTab()?.tab;
        return TABS.find((each) => each.tab === wanted)?.tab ?? DEFAULT_TAB;
    };
    // The part changed last; cleared when a tab is chosen, so undo and redo act on its field.
    const [lastPart, setLastPart] = createSignal<Part | 'name' | null>(null);
    // Of the text canceled last, until another is edited: that a change made elsewhere went with it.
    const [overwrote, setOverwrote] = createSignal(false);
    const canceled = (outcome: unknown) => {
        setOverwrote((outcome as EditCanceled | undefined)?.overwrote === true);
    };
    const writers = new Map<Part, FieldWriter>();
    const nameNow = () => card()?.card?.name ?? '';
    const naming = heldEdit({
        stored: nameNow,
        save: async (next) => {
            if (isNew) await setParts(client, { name: next });
            else if (next.trim() !== '' && next.trim() !== nameNow())
                await props.ports.actions.rename(props.character, next.trim());
        },
        failed,
        kept: () => edits()?.typedName,
        keep: async (typed) => {
            const result = await client.send('characterEditor.typeName', { name: typed });
            if (!result.ok) failed(text`Not saved: ${result.error as Data}`);
        },
    });
    const nameEditing: TextEdit = {
        ...naming.edit,
        begin() {
            setLastPart(null);
            naming.edit.begin();
        },
        cancel(how) {
            setLastPart('name');
            return naming.edit.cancel(how);
        },
    };
    const scopes = undoScopes<Part>();
    let choices = 0;
    const choose = async (value: string) => {
        const choice = ++choices;
        setLastPart(null);
        setChosenTab(value);
        const result = await client.send('characterEditor.showTab', { tab: value });
        if (choice === choices) setChosenTab(null);
        if (!result.ok) failed(text`Not saved: ${result.error as Data}`);
    };

    const recoveryCount = client.view<number>(RECOVERIES_VIEW);
    const recoveries = createMemo(() => recoveryCount() ?? 0);
    const counts = isNew
        ? NO_COUNTS
        : cardCounts(props.character, client, () => [
              recoveries(),
              card()?.card?.name,
              ...TEXT_FIELDS.map((field) => card()?.card?.text[field]),
              greetings()
                  ?.greetings?.list.map((each) => each.text)
                  .join('\u0000'),
          ]);

    // Undo and redo act on one part, as a text field's own undo does: the one focus is in, else the one changed last,
    // else the shown tab's field.
    const part = (): Part | 'name' | null =>
        scopes.focused() ?? lastPart() ?? TABS.find((each) => each.tab === shown())?.field ?? null;
    // Greeting for the pager to show after a greeting list undo or redo.
    const [reveal, setReveal] = createSignal<number | null>(null);
    // Nothing happens when the part has nothing to undo or redo, as with a text field's own undo.
    const step = async (which: 'undo' | 'redo') => {
        const field = part();
        setOverwrote(false);
        if (field === 'name') {
            if (which === 'undo') naming.restore();
            return;
        }
        await Promise.allSettled([...writes]);
        if (field === null || !(edits()?.[which] ?? []).includes(field)) return;
        const edit = writers.get(field)?.undoneIn() ?? null;
        const result = await client.send(`characterEditor.${which}`, { field, ...(edit === null ? {} : { edit }) });
        if (!result.ok) throw text`Not done: ${result.error as Data}`;
        if (field === GREETINGS_PART) {
            const outcome = result.outcome as StepOutcome;
            if (outcome) setReveal(outcome.show);
        }
    };
    const undo = () => step('undo');
    const redo = () => step('redo');
    const can = (which: 'undo' | 'redo') => {
        const field = part();
        if (field === 'name') return which === 'undo' && naming.canRestore();
        return field !== null && (edits()?.[which] ?? []).includes(field);
    };
    // The editors take these keys themselves; these cover the page's other parts (the greeting pager, the values).
    onCleanup(
        commands.register([
            {
                id: 'characterEditor.undo',
                label: text`Undo Field Change`,
                category: text`Character`,
                keys: ['$mod+z'],
                when: () => tab.active(),
                run: () => void undo().catch(failed),
            },
            {
                id: 'characterEditor.redo',
                label: text`Redo Field Change`,
                category: text`Character`,
                keys: ['$mod+shift+z', 'ctrl+y'],
                when: () => tab.active(),
                run: () => void redo().catch(failed),
            },
        ]),
    );

    const editing: Editing = {
        character: props.character,
        client,
        ports: props.ports,
        page: PAGE,
        scopes,
        touched: setLastPart,
        name: { ...naming, edit: nameEditing },
        names,
        writers,
        canceled,
        undo: () => void undo().catch(failed),
        redo: () => void redo().catch(failed),
        track,
        writing,
        failed,
    };

    for (const field of TEXT_FIELDS) {
        const writer = fieldWriter({
            page: PAGE,
            read: () => {
                const now = card()?.card;
                return now ? { text: now.text[field], includes: edits()?.includes[field] } : null;
            },
            send: (payload) => client.send('characterEditor.write', { field, ...payload }),
            cancel: (payload) => client.send('characterEditor.cancel', { field, ...payload }),
            canceled,
            finish: (edit) => void client.send('characterEditor.finish', { field, edit }),
            undo: editing.undo,
            redo: editing.redo,
            edited: () => setLastPart(field),
            track: writing,
        });
        writers.set(field, writer);
        createEffect(
            () => [card()?.card?.text[field], edits()?.includes[field]],
            () => writer.heard(),
        );
    }
    // A component rather than a function called in a child hole: the kit's compiled `memo` reads through, so such a call
    // runs again whenever a sibling hole changes (the token count first showing), drawing a new editor that has lost
    // focus and dropped what the old one hadn't written yet.
    const FieldEditor = (each: {
        field: TextField;
        kind: CardTextKind;
        label: Text;
        placeholder: Text;
        find?: boolean;
    }) => (
        <UndoScope of={scopes} part={each.field}>
            <Edit of={writers.get(each.field)!.editing}>
                <UserTextEditor
                    label={each.label}
                    placeholder={each.placeholder}
                    document={writers.get(each.field)!.document}
                    voice={cardVoice(props.character, each.kind, names())}
                    find={each.find === true}
                />
            </Edit>
        </UndoScope>
    );

    // Creates the character, which the tab then edits, and starts with it.
    const create = async () => {
        await settled();
        const result = await tab.client.send('characterEditor.create', {});
        if (!result.ok) throw text`Not created: ${result.error as Data}`;
        const { character, missing } = result.outcome as Created;
        if (missing.tags > 0)
            notices.show({
                tone: 'warning',
                text: text`${missing.tags} of its tags no longer exist and were not added.`,
            });
        if (missing.lorebooks.length > 0)
            notices.show({
                tone: 'warning',
                text: text`These worlds no longer exist and were not linked: ${missing.lorebooks.join(', ') as Data}`,
            });
        const why = await props.ports.begin(character);
        if (why !== null) notices.failed(why);
    };
    const setTags = (ids: string[]) => {
        void client.send('characterEditor.newParts', { tags: ids }).then((result) => {
            if (!result.ok) failed(text`Tags not saved: ${result.error as Data}`);
        });
    };
    const setTagUses = (tagUses: Record<string, boolean>) => {
        void client.send('characterEditor.newParts', { tagUses }).then((result) => {
            if (!result.ok) failed(text`Tags not saved: ${result.error as Data}`);
        });
    };
    const lorebooks: LinkedLorebooks = isNew
        ? newLorebooks(client, () => props.ports.lorebooks())
        : {
              all: () => props.ports.lorebooks(),
              main: () => card()?.card?.lorebook ?? null,
              others: () => card()?.card?.extraBooks ?? [],
              linkMain: (lorebook) => props.ports.actions.linkLorebook(props.character, lorebook),
              linkOthers: (ids) => props.ports.actions.linkLorebooks(props.character, ids),
          };
    const name = () => card()?.card?.name;
    const [detailsOpen, setDetailsOpen] = createSignal(false);
    const title = () => {
        const named = name();
        return named === undefined || named === '' ? text`New character` : text`${named}`;
    };

    const isEmpty = ({ field }: TabSpec) =>
        field === null ? greetings()?.greetings?.list.length === 0 : card()?.card?.text[field] === '';
    const panel = (id: string) => {
        const each = TABS.find((spec) => spec.tab === id);
        if (each === undefined) return null;
        if (each.field === null)
            return (
                <Greetings
                    editing={editing}
                    name={name()}
                    count={counts.greeting}
                    reveal={reveal()}
                    revealed={() => setReveal(null)}
                />
            );
        const field = each.field;
        return (
            <Stack>
                <Show when={field === 'system_prompt' || field === 'post_history_instructions'}>
                    <UndoScope of={scopes} part={field}>
                        <Original editing={editing} field={field} />
                    </UndoScope>
                </Show>
                <Show when={counts.field(field)}>{(count) => <Note text={text`~${count()} tokens`} />}</Show>
                <UndoScope of={scopes} part={field}>
                    <CardText
                        writer={writers.get(field)!}
                        source={card()?.card?.text[field] ?? ''}
                        voice={cardVoice(props.character, each.kind, names())}
                        label={each.label}
                        placeholder={each.placeholder}
                        find={each.find === true}
                    />
                </UndoScope>
                <Show when={field === 'depth_prompt'}>
                    <NoteDepth editing={editing} />
                </Show>
            </Stack>
        );
    };

    return (
        <Page
            title={title()}
            actions={
                isNew ? (
                    <NewActions editing={editing} can={can} create={create} />
                ) : (
                    <Actions editing={editing} can={can} />
                )
            }
            status={
                <>
                    <Show when={trouble()}>{(why) => <Status tone="error" text={why()} />}</Show>
                    <Show when={overwrote()}>
                        <Status
                            tone="warning"
                            text={text`Canceling also reverted a change made in another window.`}
                            action={{ label: text`Undo`, onPress: undo }}
                        />
                    </Show>
                </>
            }
        >
            <Show when={!isNew} fallback={<NewHeader editing={editing} lorebook={lorebooks.main()} />}>
                <Header editing={editing} totals={counts.totals()} lorebook={lorebooks.main()} />
            </Show>
            <Show when={isNew} fallback={<props.tags.of character={props.character} />}>
                <props.tags.new
                    ids={card()?.card?.new?.tags ?? []}
                    set={setTags}
                    uses={card()?.card?.new?.tagUses ?? {}}
                    setUses={setTagUses}
                />
            </Show>
            <Section
                title={text`Advanced Definitions`}
                collapsible
                open={detailsOpen()}
                onOpenChange={setDetailsOpen}
            >
                <For each={DETAIL_FIELDS}>
                    {(each) => (
                        <Field label={each.label}>
                            <FieldEditor
                                field={each.field}
                                kind="literal"
                                label={each.label}
                                placeholder={each.placeholder}
                            />
                        </Field>
                    )}
                </For>
                <Talkativeness editing={editing} />
            </Section>
            <WorldLink lorebooks={lorebooks} />
            <Tabs
                label={text`Fields`}
                tabs={TABS.map((each) => ({ id: each.tab, label: each.label, empty: isEmpty(each) }))}
                selected={shown()}
                onSelect={(value) => void choose(value)}
                panel={panel}
            />
        </Page>
    );
}
