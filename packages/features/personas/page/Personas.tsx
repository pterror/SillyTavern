/** @jsxImportSource @st/kit */
import { createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import {
    Avatar,
    Badge,
    Button,
    Dialog,
    Edit,
    Field,
    For,
    Form,
    Inline,
    Note,
    NumberField,
    Page,
    Picker,
    PictureGrid,
    Row,
    Select,
    Show,
    Split,
    Stack,
    Status,
    TextEditor,
    TextField,
    chooseFiles,
    download,
    piece,
    useTextMatch,
} from '@st/kit';
import type { Child, MenuAction, PictureItem, SelectOption, TextEdit } from '@st/kit';
import { useCommands, useTab } from '@st/page/app';
import type { ActionResult } from '@st/page/app';
import { heldEdit } from '@st/page/held-edit';
import type { HeldEdit } from '@st/page/held-edit';
import { RECOVERIES_VIEW } from '@st/protocol';
import type { Payload } from '@st/protocol';
import { levelText } from '@st/protocol/levels';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { Upload } from '@st/protocol/upload';
import { FROM_MESSAGE, IN_USE_VIEW, OPENED_VIEW, VIEW } from '../protocol.ts';
import type {
    actions,
    Backup,
    InUseView,
    Lorebook,
    Made,
    OpenedView,
    Persona,
    PersonasView,
    Position,
    Restored,
    Role,
    Tokens,
} from '../protocol.ts';

type Actions = typeof actions;

/**
 * What can be done with any character, as its own page does it: each asks what it has to, and rejects with why it
 * failed, a Text. `character` and `lorebook` are always ids. `listed`: puts it in these lists and takes it out of the
 * others; resolves to why not, or null.
 */
export type CharacterPorts = {
    rename(character: string, name: string): Promise<void>;
    duplicate(character: string): Promise<void>;
    remove(characters: readonly string[]): Promise<void>;
    changePicture(character: string): Promise<void>;
    cropPicture(character: string): Promise<void>;
    linkLorebook(character: string, lorebook: string | null): Promise<void>;
    listed(character: string, lists: ('characters' | 'personas')[]): Promise<string | null>;
    edit(character: string): void;
};

/**
 * `levels`: the level range's controls; `thumbnailSize`, `sortOrder`: those settings' controls. `worlds`: the user's
 * lorebooks; `openWorld` opens one in the Worlds page. `openUsageStats`: opens the user's usage stats; resolves to
 * why it didn't, or null. All given by the composition root.
 */
export type PersonasProps = {
    characters: CharacterPorts;
    levels: Child;
    thumbnailSize: Child;
    sortOrder: Child;
    worlds: () => readonly Lorebook[];
    openWorld: (world: string) => void;
    openUsageStats: () => Promise<Text | null>;
};

const POSITION_OPTIONS = [
    { value: 'none', label: text`None (disabled)` },
    { value: 'prompt', label: text`In Story String / Prompt Manager` },
    { value: 'before_note', label: text`Top of Author’s Note` },
    { value: 'after_note', label: text`Bottom of Author’s Note` },
    { value: 'chat', label: text`At Depth` },
] as const satisfies readonly (SelectOption & { value: Position })[];
const ROLE_OPTIONS = [
    { value: 'system', label: text`System` },
    { value: 'user', label: text`User` },
    { value: 'assistant', label: text`Assistant` },
] as const satisfies readonly (SelectOption & { value: Role })[];

// The lorebook picker's option for none; no lorebook has this id.
const NO_WORLD = '';

// Settles once it is done; a refusal rejects with why, for the control to show.
async function done<T extends { ok: true } | { ok: false; error: string }>(
    sent: Promise<T>,
): Promise<T & { ok: true }> {
    const result = await sent;
    if (!result.ok) throw text`Not saved: ${result.error as Data}`;
    return result as T & { ok: true };
}

/** What a dialog asks: drawn until `answer` is called. */
type Asking = (answer: () => void) => Child;

/**
 * The characters of the Personas list in a picture grid, with one open for editing beside it (the one the user plays
 * until another is opened). Choosing one plays it: it is stated at the top of the tab's level range, and opened. Its
 * other actions are in its menu, and picked ones are deleted together.
 */
export function Personas(props: PersonasProps) {
    const { client } = useTab();
    const view = client.view<PersonasView>(VIEW);
    const inUse = client.view<InUseView>(IN_USE_VIEW);
    const matches = useTextMatch();
    const [search, setSearch] = createSignal('');
    const [notice, setNotice] = createSignal<Text | null>(null);
    const openedView = client.view<OpenedView>(OPENED_VIEW);
    const openId = () => openedView()?.character ?? null;
    // In a narrow container, whether the grid shows instead of the open persona.
    const [listShown, setListShown] = createSignal(true);
    const [asking, setAsking] = createSignal<Asking | null>(null);
    const send = <T extends keyof Actions>(
        type: T,
        payload: Payload<Actions, T>,
    ): Promise<ActionResult & { ok: true }> => done(client.send(type, payload));
    // Draws `dialog` until it answers; settles then.
    const ask = (dialog: Asking) =>
        new Promise<void>((resolve) => {
            setAsking(
                () => (answer: () => void) =>
                    dialog(() => {
                        answer();
                        resolve();
                    }),
            );
        });
    const answered = () => setAsking(null);
    const shownDialog = createMemo(() => asking()?.(answered) ?? null);

    const byId = createMemo(() => new Map((view()?.personas ?? []).map((each) => [each.character, each])));
    const shown = createMemo(() =>
        (view()?.personas ?? []).filter((each) => matches(search(), each.name, each.title, each.description)),
    );
    const opened = () => byId().get(openId() ?? inUse()?.character ?? '') ?? null;
    const openedIds = createMemo(() => [opened()?.character].filter((id) => id !== undefined), {
        equals: (a, b) => a[0] === b[0],
    });
    const itemOf = (character: string): PictureItem => {
        const persona = byId().get(character);
        return persona === undefined
            ? { title: text``, picture: null }
            : { title: text`${persona.name}`, picture: persona.thumbnail };
    };

    const open = (character: string) => {
        setListShown(false);
        void send('personas.open', { character });
    };
    // Another page can open one here too.
    createEffect(openId, (character) => {
        if (character !== null) setListShown(false);
    });
    const use = async (character: string) => {
        open(character);
        await send('personas.use', { character });
    };

    const create = (image: Upload | null) =>
        ask((answer) => (
            <NameDialog
                onCancel={answer}
                onSave={async (name) => {
                    const made = await client.send('personas.create', { name }, image ?? undefined);
                    if (!made.ok) throw text`The persona was not made: ${made.error as Data}`;
                    open((made.outcome as Made).character);
                    answer();
                }}
            />
        ));
    const createFromImage = async () => {
        const [chosen] = await chooseFiles({ accept: 'image/*' });
        if (chosen !== undefined) await create(chosen);
    };
    const backup = async () => {
        const made = await send('personas.backup', {});
        const file = made.outcome as Backup;
        download(file.fileName, file.json, 'application/json');
    };
    const restore = async () => {
        setNotice(null);
        const [chosen] = await chooseFiles({ accept: '.json,application/json' });
        if (chosen === undefined) return;
        let given: unknown;
        try {
            given = JSON.parse(await chosen.text()) as unknown;
        } catch {
            throw text`Not a personas backup file.`;
        }
        const { skipped } = (await send('personas.restore', { backup: given })).outcome as Restored;
        if (skipped.length > 0) setNotice(text`Already here, so not restored: ${skipped.join(', ') as Data}`);
    };
    const usageStats = async () => {
        const why = await props.openUsageStats();
        if (why !== null) throw why;
    };

    const isElsewhere = (character: string) => byId().get(character)?.elsewhere === true;
    const itemActions = (character: string): MenuAction[] => [
        { label: text`Edit`, icon: 'edit', onPress: () => open(character) },
        { label: text`Open in Character Editor`, icon: 'character', onPress: () => props.characters.edit(character) },
        { label: text`Duplicate`, icon: 'copy', onPress: () => props.characters.duplicate(character) },
        ...(isElsewhere(character)
            ? [
                  {
                      label: text`Remove from Personas`,
                      onPress: async () => {
                          const why = await props.characters.listed(character, ['characters']);
                          if (why !== null) setNotice(text`Not removed: ${why as Data}`);
                      },
                  },
              ]
            : []),
        {
            label: isElsewhere(character) ? text`Delete Character…` : text`Delete…`,
            icon: 'delete',
            onPress: () => props.characters.remove([character]),
        },
    ];
    const bulkActions = (picked: readonly string[]): MenuAction[] => [
        { label: text`Delete…`, icon: 'delete', onPress: () => props.characters.remove(picked) },
    ];

    const grid = (): Child => (
        <PictureGrid
            label={text`Personas`}
            items={shown().map((each) => each.character)}
            item={itemOf}
            current={inUse()?.character}
            onOpen={use}
            actions={itemActions}
            bulk={bulkActions}
            header={
                <Row>
                    <TextField
                        label={text`Search`}
                        kind="search"
                        value={search()}
                        onChange={(typed) => {
                            setSearch(typed);
                        }}
                    />
                    {props.sortOrder}
                </Row>
            }
        />
    );

    return (
        <Page
            title={text`Personas`}
            actions={
                <Row>
                    <Button label={text`New persona`} icon="add" onPress={() => create(null)} />
                    <Button label={text`New Persona from Image`} icon="image" onPress={createFromImage} />
                    <Button label={text`Usage stats`} icon="stats" onPress={usageStats} />
                    <Button label={text`Back up`} onPress={backup} />
                    <Button label={text`Restore`} onPress={restore} />
                </Row>
            }
            status={<Show when={notice()}>{(said) => <Status tone="warning" text={said()} />}</Show>}
        >
            <Stack>
                {props.levels}
                <InUse
                    inUse={inUse()}
                    onOpen={(character) => (byId().has(character) ? open(character) : props.characters.edit(character))}
                    onUnset={() => send('personas.unset', {})}
                />
                {props.thumbnailSize}
                <Split
                    list={grid()}
                    detail={
                        <For each={openedIds()} fallback={<Note text={text`Select a persona to edit.`} />}>
                            {(id) => {
                                // As it was last, once it is gone.
                                const persona = createMemo<Persona>((before) => byId().get(id) ?? before!);
                                return (
                                    <Editor
                                        persona={persona()}
                                        isPlayed={inUse()?.character === persona().character && inUse()?.atTop === true}
                                        onUse={() => send('personas.use', { character: id })}
                                        onChange={(change) => send('personas.change', { character: id, ...change })}
                                        countTokens={async () => {
                                            const counted = await client.send('personas.tokens', {
                                                character: id,
                                            });
                                            return counted.ok ? (counted.outcome as Tokens).count : null;
                                        }}
                                        characters={props.characters}
                                        worlds={props.worlds}
                                        openWorld={props.openWorld}
                                        failed={setNotice}
                                    />
                                );
                            }}
                        </For>
                    }
                    narrow={listShown() || opened() === null ? 'list' : 'detail'}
                    onBack={() => void setListShown(true)}
                    backLabel={text`All personas`}
                />
            </Stack>
            {shownDialog()}
        </Page>
    );
}

// Whom the user plays within the range and the level stating it, with taking it back there.
function InUse(props: {
    inUse: InUseView | undefined;
    onOpen: (character: string) => void;
    onUnset: () => Promise<unknown>;
}) {
    const stated = (level: string) => <Badge text={levelText(level) ?? text`Unknown level`} of={level} />;
    const played = () => {
        const { character, name, missing } = props.inUse ?? { character: null, name: null, missing: false };
        return character === null || missing ? null : { character, name: (name ?? '') as Data };
    };
    return (
        <Stack>
            <Show when={props.inUse?.missing}>
                <Status tone="warning" text={text`The persona these levels name is gone.`} />
            </Show>
            <Row>
                <Show when={props.inUse?.level} fallback={<Note text={text`No persona is in use at these levels.`} />}>
                    {(level) => (
                        <Show when={played()} fallback={<Inline>{text`Stated at ${piece(stated(level()))}.`}</Inline>}>
                            {(persona) => {
                                const button = () => (
                                    <Button
                                        label={text`${persona().name}`}
                                        onPress={() => props.onOpen(persona().character)}
                                    />
                                );
                                return (
                                    <Inline>
                                        {level() === FROM_MESSAGE
                                            ? text`${piece(button())} is in use here, as in your messages above.`
                                            : text`${piece(button())} is in use, stated at ${piece(stated(level()))}.`}
                                    </Inline>
                                );
                            }}
                        </Show>
                    )}
                </Show>
                <Show when={props.inUse?.atTop}>
                    <Button label={text`Unset persona`} icon="clear" onPress={props.onUnset} />
                </Show>
            </Row>
        </Stack>
    );
}

// A persona's picture, names and prompt fields. Drawn for one persona; its texts are each saved once their editing is
// done, the rest as it is changed.
function Editor(props: {
    persona: Persona;
    // At the top of the tab's level range.
    isPlayed: boolean;
    onUse: () => Promise<unknown>;
    onChange: (change: Omit<Payload<Actions, 'personas.change'>, 'character'>) => Promise<unknown>;
    // Of its description; null if they weren't counted.
    countTokens: () => Promise<number | null>;
    characters: CharacterPorts;
    worlds: () => readonly Lorebook[];
    openWorld: (world: string) => void;
    failed: (why: Text) => void;
}) {
    const tab = useTab();
    const persona = () => props.persona;
    // The text whose editing was canceled last, until another is edited.
    const [canceled, setCanceled] = createSignal<HeldEdit | null>(null);
    const textOf = (stored: () => string, save: (next: string) => Promise<unknown>): HeldEdit => {
        const held = heldEdit({
            stored,
            save: (next) => {
                const run = save(next);
                tab.holdClose(run);
                return run;
            },
            failed: props.failed,
        });
        const edit: TextEdit = {
            ...held.edit,
            begin() {
                setCanceled(null);
                held.edit.begin();
            },
            cancel(how) {
                setCanceled(held);
                return held.edit.cancel(how);
            },
        };
        // Closed, or another persona opened, without focus having gone elsewhere first.
        onCleanup(() => {
            if (untrack(edit.isOpen)) edit.left(Promise.resolve());
        });
        return { ...held, edit };
    };
    const name = textOf(
        () => persona().name,
        async (next) => {
            const { character, name: now } = untrack(persona);
            if (next.trim() !== '' && next.trim() !== now) await props.characters.rename(character, next.trim());
        },
    );
    const title = textOf(
        () => persona().title,
        (next) => props.onChange({ title: next }),
    );
    const description = textOf(
        () => persona().description,
        (next) => props.onChange({ description: next }),
    );
    const canUndo = () => canceled()?.canRestore() === true;
    const undo = () => canceled()?.restore();
    onCleanup(
        useCommands().register([
            {
                id: 'personas.undo',
                label: text`Undo Cancel Edit`,
                category: text`Personas`,
                keys: ['$mod+z'],
                when: () => tab.active() && canUndo(),
                run: undo,
            },
        ]),
    );
    const [tokens, setTokens] = createSignal<number | null>(null);
    const recoveryCount = tab.client.view<number>(RECOVERIES_VIEW);
    const recoveries = createMemo(() => recoveryCount() ?? 0);
    createEffect(
        () => [persona().description, recoveries()],
        () => {
            let current = true;
            void props.countTokens().then((count) => {
                if (current) setTokens(count);
            });
            return () => {
                current = false;
            };
        },
    );
    const worldOptions = () => {
        const linked = persona().lorebook;
        const all = props.worlds();
        const optionOf = ({ id, name }: Lorebook) => ({ id, label: text`${name}` });
        const unlisted = linked === null || all.some(({ id }) => id === linked.id) ? [] : [linked];
        return [{ id: NO_WORLD, label: text`None` }, ...unlisted.map(optionOf), ...all.map(optionOf)];
    };
    return (
        <Stack>
            <Row>
                <Avatar
                    label={text`Image`}
                    of={{ images: [{ url: persona().thumbnail ?? '', still: null }], collage: false }}
                    animated
                />
                <Stack>
                    <Field label={text`Name`}>
                        <LineEdit of={name} />
                    </Field>
                    <Field label={text`Title`} help={text`Shown beside the name; display only.`}>
                        <LineEdit of={title} />
                    </Field>
                    <Row>
                        <Show
                            when={props.isPlayed}
                            fallback={
                                <Button label={text`Use`} icon="check" tone="primary" onPress={() => props.onUse()} />
                            }
                        >
                            <Badge text={text`In use`} />
                        </Show>
                        <Button
                            label={text`Change the image`}
                            icon="image"
                            iconOnly
                            onPress={() => props.characters.changePicture(persona().character)}
                        />
                        <Button
                            label={text`Crop the image`}
                            icon="crop"
                            iconOnly
                            onPress={() => props.characters.cropPicture(persona().character)}
                        />
                        <Button label={text`Undo`} icon="undo" iconOnly disabled={!canUndo()} onPress={undo} />
                    </Row>
                </Stack>
            </Row>
            <Field label={text`Description`}>
                <Edit of={description.edit}>
                    <TextEditor
                        value={description.value()}
                        syntax="prompt"
                        placeholder={text`Example: [{{user}} is a 28-year-old Romanian cat girl.]`}
                        focus={description.focus}
                        onType={description.type}
                        onChange={() => undefined}
                    />
                </Edit>
            </Field>
            <Show when={tokens()}>{(count) => <Note text={text`~${count()} tokens`} />}</Show>
            <Field label={text`Position`}>
                <Select
                    value={persona().position}
                    options={POSITION_OPTIONS}
                    onChange={(position) => props.onChange({ position: position as Position })}
                />
            </Field>
            <Show when={persona().position === 'chat'}>
                <Row>
                    <Field label={text`Depth`}>
                        <NumberField
                            value={persona().depth}
                            min={0}
                            max={9999}
                            step={1}
                            onChange={(depth) => props.onChange({ depth })}
                        />
                    </Field>
                    <Field label={text`Role`}>
                        <Select
                            value={persona().role}
                            options={ROLE_OPTIONS}
                            onChange={(role) => props.onChange({ role: role as Role })}
                        />
                    </Field>
                </Row>
            </Show>
            <Row>
                <Field label={text`Persona Lore`}>
                    <Picker
                        value={persona().lorebook?.id ?? NO_WORLD}
                        options={worldOptions()}
                        onChange={(id) =>
                            props.characters.linkLorebook(persona().character, id === NO_WORLD ? null : id)
                        }
                    />
                </Field>
                <Show when={persona().lorebook}>
                    {(linked) => (
                        <Button
                            label={text`Open Persona Lore`}
                            icon="world"
                            iconOnly
                            onPress={() => props.openWorld(linked().id)}
                        />
                    )}
                </Show>
            </Row>
        </Stack>
    );
}

function LineEdit(props: { of: HeldEdit }) {
    return (
        <Edit of={props.of.edit} line>
            <TextField
                value={props.of.value()}
                focus={props.of.focus}
                onType={props.of.type}
                onChange={() => undefined}
                onConfirm={() => props.of.edit.left(Promise.resolve())}
            />
        </Edit>
    );
}

function NameDialog(props: { onSave: (name: string) => Promise<void>; onCancel: () => void }) {
    const [name, setName] = createSignal('');
    const save = async () => {
        if (name().trim() === '') throw text`Give it a name.`;
        await props.onSave(name().trim());
    };
    return (
        <Dialog title={text`New persona`} onClose={props.onCancel}>
            <Form
                submitLabel={text`Save`}
                onSubmit={save}
                actions={<Button label={text`Cancel`} onPress={props.onCancel} />}
            >
                <TextField
                    label={text`Name`}
                    value={name()}
                    onChange={(typed) => {
                        setName(typed);
                    }}
                />
            </Form>
        </Dialog>
    );
}
