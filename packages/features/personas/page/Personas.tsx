/** @jsxImportSource @st/kit */
import { createEffect, createMemo, createSignal } from 'solid-js';
import {
    Avatar,
    Badge,
    Button,
    Dialog,
    Field,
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
import type { Child, MenuAction, PictureItem, SelectOption } from '@st/kit';
import { useTab } from '@st/page/app';
import type { ActionResult } from '@st/page/app';
import type { Payload } from '@st/protocol';
import { levelText } from '@st/protocol/levels';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { Upload } from '@st/protocol/upload';
import { POSITIONS, ROLES, VIEW } from '../protocol.ts';
import type { actions, Backup, Crop, Fields, Persona, PersonasView, SORT_ORDERS, SortOrder } from '../protocol.ts';

type Actions = typeof actions;

/**
 * Services from the old page. `crop`: the image cropper, null if cancelled. `imageFile`: an image the browser can't
 * draw, converted to one it can. `attributeMessages`: attributes the chat's user messages to the persona in use.
 * `countTokens`: the text's token count with the connection's tokenizer, or null if it can't be counted.
 */
export type OldPage = {
    crop(image: string, crop: Crop | null): Promise<{ crop: Crop | null } | null>;
    imageFile(file: Upload): Promise<Upload>;
    attributeMessages(): Promise<void>;
    countTokens(text: string): Promise<number | null>;
};

/**
 * `levels`: the level range's controls; `thumbnailSize`: the thumbnail size setting's control. `worlds`: the user's
 * world names, for a persona's lorebook; `openWorld` opens one in the Worlds page. `openUsageStats`: opens the usage
 * stats of every chat; resolves to why it didn't, or null. All given by the composition root.
 */
export type PersonasProps = {
    old: OldPage;
    levels: Child;
    thumbnailSize: Child;
    worlds: () => readonly Data[];
    openWorld: (world: string) => void;
    openUsageStats: () => Promise<Text | null>;
};

const POSITION_OPTIONS: readonly SelectOption[] = [
    { value: String(POSITIONS.none), label: text`None (disabled)` },
    { value: String(POSITIONS.inPrompt), label: text`In Story String / Prompt Manager` },
    { value: String(POSITIONS.topOfNote), label: text`Top of Author’s Note` },
    { value: String(POSITIONS.bottomOfNote), label: text`Bottom of Author’s Note` },
    { value: String(POSITIONS.atDepth), label: text`In-chat @ Depth` },
];
const ROLE_OPTIONS: readonly SelectOption[] = [
    { value: String(ROLES.system), label: text`System` },
    { value: String(ROLES.user), label: text`User` },
    { value: String(ROLES.assistant), label: text`Assistant` },
];
const SORT_OPTIONS: readonly (SelectOption & { value: SortOrder })[] = [
    { value: 'az', label: text`A to Z` },
    { value: 'za', label: text`Z to A` },
];
SORT_OPTIONS satisfies readonly { value: (typeof SORT_ORDERS)[number] }[];

// The lorebook picker's option for none; no world is named ''.
const NO_WORLD = '';

// Settles once the action is done; a refusal rejects with why, for the control to show.
async function done(sent: Promise<ActionResult>): Promise<ActionResult & { ok: true }> {
    const result = await sent;
    if (!result.ok) throw text`Not saved: ${result.error as Data}`;
    return result;
}

/** What a dialog asks: drawn until `answer` is called. */
type Asking = (answer: () => void) => Child;

/**
 * The personas in a picture grid, with one open for editing beside it (the one in use until another is opened).
 * Choosing a persona uses it: it is stated at the top of the tab's level range, and opened. Its other actions are in
 * its menu, and picked ones are deleted together.
 */
export function Personas(props: PersonasProps) {
    const { client } = useTab();
    const view = client.view<PersonasView>(VIEW);
    const matches = useTextMatch();
    const [search, setSearch] = createSignal('');
    const [notice, setNotice] = createSignal<Text | null>(null);
    // In a narrow container, whether the grid shows instead of the open persona.
    const [listShown, setListShown] = createSignal(true);
    const [asking, setAsking] = createSignal<Asking | null>(null);
    const send = <T extends keyof Actions>(type: T, payload: Payload<Actions, T>, file?: Upload) =>
        done(client.send(type, payload, file));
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

    const byAvatar = createMemo(() => new Map((view()?.personas ?? []).map((each) => [each.avatar, each])));
    const shown = createMemo(() =>
        (view()?.personas ?? []).filter((each) => matches(search(), each.name, each.title, each.description)),
    );
    const opened = () => byAvatar().get(view()?.open ?? '') ?? null;
    const inUse = () => byAvatar().get(view()?.inUse.avatar ?? '') ?? null;
    const itemOf = (avatar: string): PictureItem => {
        const persona = byAvatar().get(avatar);
        return persona === undefined
            ? { title: text`${avatar as Data}`, picture: null }
            : { title: text`${persona.name}`, picture: persona.thumbnail === '' ? null : persona.thumbnail };
    };

    const open = async (avatar: string) => {
        await send('personas.view', { open: avatar });
        setListShown(false);
    };
    const use = async (avatar: string) => {
        await open(avatar);
        await send('personas.use', { avatar });
    };

    const create = () =>
        ask((answer) => (
            <NameDialog
                title={text`New persona`}
                value={'' as Data}
                onDone={async (name) => {
                    if (name !== null) await send('personas.create', { name });
                    setListShown(false);
                    answer();
                }}
            />
        ));
    const createFromImage = async () => {
        const [chosen] = await chooseFiles({ accept: 'image/*' });
        if (chosen === undefined) return;
        const image = await props.old.imageFile(chosen);
        await ask((answer) => (
            <NameDialog
                title={text`New persona`}
                value={'' as Data}
                onDone={async (name) => {
                    if (name !== null) await send('personas.upload', { name }, image);
                    setListShown(false);
                    answer();
                }}
            />
        ));
    };
    const duplicate = (persona: Persona) =>
        ask((answer) => (
            <Confirm
                title={text`Duplicate persona`}
                question={text`Make a copy of *${persona.name}*?`}
                confirm={text`Duplicate`}
                onDone={async (confirmed) => {
                    if (confirmed) await send('personas.duplicate', { avatar: persona.avatar });
                    answer();
                }}
            />
        ));
    const remove = (avatars: readonly string[]) => {
        const one = avatars.length === 1 ? byAvatar().get(avatars[0]!) : undefined;
        return ask((answer) => (
            <Confirm
                title={text`Delete personas`}
                question={
                    one === undefined
                        ? text`Delete ${avatars.length} personas and their images? This can’t be undone.`
                        : text`Delete *${one.name}* and its image? This can’t be undone.`
                }
                confirm={text`Delete`}
                tone="danger"
                onDone={async (confirmed) => {
                    if (confirmed) await send('personas.delete', { avatars: [...avatars] });
                    answer();
                }}
            />
        ));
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
        let backup: unknown;
        try {
            backup = JSON.parse(await chosen.text()) as unknown;
        } catch {
            throw text`That isn’t a backup of personas.`;
        }
        const restored = await send('personas.restore', { backup });
        const skipped = (restored.outcome as { skipped: string[] } | undefined)?.skipped ?? [];
        if (skipped.length > 0) setNotice(text`Already here, so not restored: ${skipped.join(', ') as Data}`);
    };
    const usageStats = async () => {
        const why = await props.openUsageStats();
        if (why !== null) throw why;
    };

    const itemActions = (avatar: string): MenuAction[] => {
        const persona = byAvatar().get(avatar);
        if (persona === undefined) return [];
        return [
            { label: text`Edit`, icon: 'edit', onPress: () => open(avatar) },
            { label: text`Duplicate…`, icon: 'copy', onPress: () => duplicate(persona) },
            { label: text`Delete…`, icon: 'delete', tone: 'danger', onPress: () => remove([avatar]) },
        ];
    };
    const bulkActions = (picked: readonly string[]): MenuAction[] => [
        { label: text`Delete…`, icon: 'delete', tone: 'danger', onPress: () => remove(picked) },
    ];

    const grid = (): Child => (
        <PictureGrid
            label={text`Personas`}
            items={shown().map((each) => each.avatar)}
            item={itemOf}
            current={view()?.inUse.avatar}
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
                    <Select
                        label={text`Sort`}
                        value={view()?.options.sortOrder ?? 'az'}
                        options={SORT_OPTIONS}
                        onChange={(sortOrder) => send('personas.options', { sortOrder: sortOrder as SortOrder })}
                    />
                </Row>
            }
        />
    );

    return (
        <Page
            title={text`Personas`}
            actions={
                <Row>
                    <Button label={text`New persona`} icon="add" onPress={create} />
                    <Button label={text`New persona from an image`} icon="image" onPress={createFromImage} />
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
                    view={view()}
                    inUse={inUse()}
                    onOpen={open}
                    onUnset={() => send('personas.unset', {})}
                    onAttribute={() => props.old.attributeMessages()}
                />
                {props.thumbnailSize}
                <Split
                    list={grid()}
                    detail={
                        <Show when={opened()} fallback={<Note text={text`Choose a persona to edit it.`} />}>
                            {(persona) => (
                                <Editor
                                    persona={persona()}
                                    view={view()}
                                    send={send}
                                    old={props.old}
                                    worlds={props.worlds}
                                    openWorld={props.openWorld}
                                />
                            )}
                        </Show>
                    }
                    narrow={listShown() || opened() === null ? 'list' : 'detail'}
                    onBack={() => setListShown(true)}
                    backLabel={text`All personas`}
                />
            </Stack>
            {shownDialog()}
        </Page>
    );
}

type Send = <T extends keyof Actions>(
    type: T,
    payload: Payload<Actions, T>,
    file?: Upload,
) => Promise<ActionResult & { ok: true }>;

// The persona in use within the range and the level stating it, with taking it back there and attributing the chat's
// messages to it.
function InUse(props: {
    view: PersonasView | undefined;
    inUse: Persona | null;
    onOpen: (avatar: string) => Promise<void>;
    onUnset: () => Promise<unknown>;
    onAttribute: () => Promise<void>;
}) {
    const stated = (level: string) => <Badge text={levelText(level) ?? text`Unknown level`} of={level} />;
    return (
        <Stack>
            <Show when={props.view?.inUse.missing}>
                <Status tone="warning" text={text`The persona these levels name is gone.`} />
            </Show>
            <Row>
                <Show
                    when={props.view?.inUse.level}
                    fallback={<Note text={text`No persona is in use at these levels.`} />}
                >
                    {(level) => (
                        <Show
                            when={props.inUse}
                            fallback={<Inline>{text`Stated at ${piece(stated(level()))}.`}</Inline>}
                        >
                            {(persona) => (
                                <Inline>
                                    {text`${piece(
                                        <Button
                                            label={text`${persona().name}`}
                                            look={persona().thing}
                                            onPress={() => props.onOpen(persona().avatar)}
                                        />,
                                    )} is in use, stated at ${piece(stated(level()))}.`}
                                </Inline>
                            )}
                        </Show>
                    )}
                </Show>
                <Show when={props.view?.inUse.atTop}>
                    <Button label={text`Unset persona`} icon="clear" onPress={props.onUnset} />
                </Show>
                <Show when={props.view?.chat === true && props.inUse !== null}>
                    <Button
                        label={text`Attribute every user message of this chat to the persona in use`}
                        icon="refresh"
                        iconOnly
                        onPress={props.onAttribute}
                    />
                </Show>
            </Row>
        </Stack>
    );
}

// The open persona's picture, names and prompt fields, each saved as it is changed.
function Editor(props: {
    persona: Persona;
    view: PersonasView | undefined;
    send: Send;
    old: OldPage;
    worlds: () => readonly Data[];
    openWorld: (world: string) => void;
}) {
    const persona = () => props.persona;
    const edit = (fields: Fields) => props.send('personas.edit', { avatar: persona().avatar, fields });
    const inUseAtTop = () => props.view?.inUse.avatar === persona().avatar && props.view.inUse.atTop;
    const [tokens, setTokens] = createSignal<number | null>(null);
    createEffect(
        () => persona().description,
        (description) => {
            let current = true;
            void props.old.countTokens(description).then((count) => {
                if (current) setTokens(count);
            });
            return () => {
                current = false;
            };
        },
    );
    const changeImage = async () => {
        const [chosen] = await chooseFiles({ accept: 'image/*' });
        if (chosen === undefined) return;
        await props.send('personas.upload', { avatar: persona().avatar }, await props.old.imageFile(chosen));
    };
    const crop = async () => {
        const chosen = await props.old.crop(persona().image, persona().crop);
        if (chosen !== null) await props.send('personas.crop', { avatar: persona().avatar, crop: chosen.crop });
    };
    const worldOptions = () => {
        const linked = persona().lorebook;
        const names = props.worlds();
        const named = (name: Data) => ({ id: name, label: text`${name}` });
        const gone = linked === NO_WORLD || names.includes(linked) ? [] : [named(linked)];
        return [{ id: NO_WORLD, label: text`None` }, ...gone, ...names.map(named)];
    };
    return (
        <Stack>
            <Row>
                <Avatar
                    label={text`Image`}
                    of={{ images: [{ url: persona().thumbnail, still: null }], collage: false }}
                    animated
                />
                <Stack>
                    <Field label={text`Name`}>
                        <TextField
                            value={persona().name}
                            onChange={(name) => {
                                const trimmed = name.trim();
                                return trimmed === '' || trimmed === persona().name
                                    ? undefined
                                    : edit({ name: trimmed });
                            }}
                        />
                    </Field>
                    <Field label={text`Title`} help={text`Shown beside the name; display only.`}>
                        <TextField
                            value={persona().title}
                            onChange={(title) => (title === persona().title ? undefined : edit({ title }))}
                        />
                    </Field>
                    <Row>
                        <Show
                            when={inUseAtTop()}
                            fallback={
                                <Button
                                    label={text`Use`}
                                    icon="check"
                                    tone="primary"
                                    onPress={() => props.send('personas.use', { avatar: persona().avatar })}
                                />
                            }
                        >
                            <Badge text={text`In use`} />
                        </Show>
                        <Button label={text`Change the image`} icon="image" iconOnly onPress={changeImage} />
                        <Button label={text`Crop the image`} icon="crop" iconOnly onPress={crop} />
                    </Row>
                </Stack>
            </Row>
            <Field label={text`Description`}>
                <TextEditor
                    value={persona().description}
                    syntax="prompt"
                    placeholder={text`Example: [{{user}} is a 28-year-old Romanian cat girl.]`}
                    onChange={(description) =>
                        description === persona().description ? undefined : edit({ description })
                    }
                />
            </Field>
            <Show when={tokens()}>{(count) => <Note text={text`~${count()} tokens`} />}</Show>
            <Field label={text`Position`}>
                <Select
                    value={String(persona().position)}
                    options={POSITION_OPTIONS}
                    onChange={(position) => edit({ position: Number(position) as Fields['position'] & number })}
                />
            </Field>
            <Show when={persona().position === POSITIONS.atDepth}>
                <Row>
                    <Field label={text`Depth`}>
                        <NumberField
                            value={persona().depth}
                            min={0}
                            max={9999}
                            step={1}
                            onChange={(depth) => edit({ depth })}
                        />
                    </Field>
                    <Field label={text`Role`}>
                        <Select
                            value={String(persona().role)}
                            options={ROLE_OPTIONS}
                            onChange={(role) => edit({ role: Number(role) as Fields['role'] & number })}
                        />
                    </Field>
                </Row>
            </Show>
            <Row>
                <Field label={text`Persona Lore`}>
                    <Picker
                        value={persona().lorebook}
                        options={worldOptions()}
                        onChange={(lorebook) => edit({ lorebook })}
                    />
                </Field>
                <Show when={persona().lorebook !== NO_WORLD}>
                    <Button
                        label={text`Open the persona’s world`}
                        icon="world"
                        iconOnly
                        onPress={() => props.openWorld(persona().lorebook)}
                    />
                </Show>
            </Row>
        </Stack>
    );
}

function NameDialog(props: { title: Text; value: Data; onDone: (name: string | null) => Promise<void> }) {
    const [name, setName] = createSignal<string>(props.value);
    return (
        <Dialog
            title={props.title}
            onClose={() => void props.onDone(null)}
            actions={[
                <Button
                    label={text`Save`}
                    icon="save"
                    tone="primary"
                    onPress={() => {
                        if (name().trim() === '') throw text`Give it a name.`;
                        return props.onDone(name().trim());
                    }}
                />,
                <Button label={text`Cancel`} onPress={() => props.onDone(null)} />,
            ]}
        >
            <TextField
                label={text`Name`}
                value={name()}
                onChange={(typed) => {
                    setName(typed);
                }}
            />
        </Dialog>
    );
}

function Confirm(props: {
    title: Text;
    question: Text;
    confirm: Text;
    tone?: 'danger' | undefined;
    onDone: (confirmed: boolean) => Promise<void>;
}) {
    return (
        <Dialog
            title={props.title}
            onClose={() => void props.onDone(false)}
            actions={[
                <Button
                    label={props.confirm}
                    icon={props.tone === 'danger' ? 'delete' : 'copy'}
                    tone={props.tone ?? 'primary'}
                    onPress={() => props.onDone(true)}
                />,
                <Button label={text`Cancel`} onPress={() => props.onDone(false)} />,
            ]}
        >
            <Note text={props.question} />
        </Dialog>
    );
}
