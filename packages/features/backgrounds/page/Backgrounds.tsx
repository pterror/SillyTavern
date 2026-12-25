/** @jsxImportSource @st/kit */
import { createMemo, createSignal } from 'solid-js';
import {
    Button,
    Checkbox,
    Dialog,
    MenuButton,
    Note,
    Page,
    PictureGrid,
    Row,
    Select,
    Show,
    Stack,
    Status,
    Tabs,
    TextField,
    chooseFiles,
    useTextMatch,
} from '@st/kit';
import type { Child, MenuAction, PictureItem, SelectOption } from '@st/kit';
import { useTab } from '@st/page/app';
import type { ActionResult } from '@st/page/app';
import type { Payload } from '@st/protocol';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { Upload } from '@st/protocol/upload';
import { VIEW } from '../protocol.ts';
import type {
    Background,
    BackgroundsView,
    FITTINGS,
    Fitting,
    Folder,
    SORT_ORDERS,
    SortOrder,
    actions,
} from '../protocol.ts';

type Actions = typeof actions;

/**
 * `quietPrompt`: asks the model, unseen, for a reply. `prepare`: makes a chosen file one the server takes (a video
 * as an animated image), or says why it can't. `levels`: the level range's controls; `thumbnailSize`: the
 * thumbnail size setting's control. All given by the composition root.
 */
export type BackgroundsProps = {
    quietPrompt: (prompt: string) => Promise<string>;
    prepare: (file: Upload) => Promise<Upload | Text>;
    levels: Child;
    thumbnailSize: Child;
};

const AUTO_PROMPT =
    'Ignore previous instructions and choose a location ONLY from the provided list that is the most suitable for the current scene. Do not output any other text:\n';

const FITTING_OPTIONS: readonly (SelectOption & { value: Fitting })[] = [
    { value: 'classic', label: text`Classic` },
    { value: 'cover', label: text`Cover` },
    { value: 'contain', label: text`Contain` },
    { value: 'stretch', label: text`Stretch` },
    { value: 'center', label: text`Center` },
];
const SORT_OPTIONS: readonly (SelectOption & { value: SortOrder })[] = [
    { value: 'az', label: text`A to Z` },
    { value: 'za', label: text`Z to A` },
    { value: 'newest', label: text`Newest` },
    { value: 'oldest', label: text`Oldest` },
];
FITTING_OPTIONS satisfies readonly { value: (typeof FITTINGS)[number] }[];
SORT_OPTIONS satisfies readonly { value: (typeof SORT_ORDERS)[number] }[];

// The folder choice's value for every background.
const ALL = '';
const VIDEO = /\.(mp4|webm|mov|mkv|avi)$/i;

type Shelf = 'system' | 'chat';

// Settles once the action is done; a refusal rejects with why, for the control to show.
async function done(sent: Promise<ActionResult>): Promise<void> {
    const result = await sent;
    if (!result.ok) throw text`Not saved: ${result.error as Data}`;
}

/** What a dialog asks: drawn until `answer` is called. */
type Asking = (answer: () => void) => Child;

/**
 * The backgrounds of the library and of the tab's chat, in picture grids. Choosing one applies it at once; its other
 * actions are in its menu, and picked ones are moved, removed from a folder or deleted together. Settings resolve
 * within the tab's level range; edits write at its top.
 */
export function Backgrounds(props: BackgroundsProps) {
    const { client } = useTab();
    const view = client.view<BackgroundsView>(VIEW);
    const matches = useTextMatch();
    const [shelf, setShelf] = createSignal<Shelf>('system');
    const [search, setSearch] = createSignal('');
    const [folder, setFolder] = createSignal(ALL);
    const [busy, setBusy] = createSignal<Text | null>(null);
    const [notice, setNotice] = createSignal<Text | null>(null);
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

    const shownFolder = createMemo(() => view()?.folders.find((each) => each.id === folder()) ?? null);
    const system = createMemo(() => {
        const open = shownFolder()?.id ?? null;
        return (view()?.system ?? []).filter(
            (each) => (open === null || each.folders.includes(open)) && matches(search(), each.title),
        );
    });
    const chat = createMemo(() => (view()?.chat ?? []).filter((each) => matches(search(), each.title)));
    const byFile = createMemo(
        () => new Map([...(view()?.system ?? []), ...(view()?.chat ?? [])].map((each) => [each.file, each])),
    );
    const itemOf = (file: string): PictureItem => {
        const background = byFile().get(file);
        return background === undefined
            ? { title: text`${file as Data}`, picture: null }
            : {
                  title: text`${background.title}`,
                  picture: VIDEO.test(background.file) ? background.url : background.thumbnail,
                  video: VIDEO.test(background.file),
              };
    };

    const upload = async () => {
        setNotice(null);
        for (const chosen of await chooseFiles({ accept: 'image/*,video/*', multiple: true })) {
            if (VIDEO.test(chosen.name)) setBusy(text`Converting video… this can take several minutes.`);
            let file: Upload | Text;
            try {
                file = await props.prepare(chosen);
            } finally {
                setBusy(null);
            }
            if (!('name' in file)) {
                setNotice(file);
                continue;
            }
            await send('backgrounds.upload', { chat: shelf() === 'chat' }, file);
        }
    };
    const autoSelect = async () => {
        const titles = (view()?.system ?? []).map((each) => each.title).filter((title) => title.length > 0);
        if (titles.length === 0) throw text`No backgrounds. Add images to the backgrounds folder.`;
        setBusy(text`Choosing a background…`);
        try {
            const reply = await props.quietPrompt(AUTO_PROMPT + titles.map((title) => `- ${title}`).join('\n'));
            await send('backgrounds.pickByTitle', { reply });
        } finally {
            setBusy(null);
        }
    };

    const rename = (background: Background) =>
        ask((answer) => (
            <NameDialog
                title={text`Rename background`}
                value={background.title}
                onDone={async (name) => {
                    if (name !== null && name !== background.title)
                        await send('backgrounds.rename', { file: background.file, name });
                    answer();
                }}
            />
        ));
    const copyToLibrary = (background: Background) =>
        ask((answer) => (
            <NameDialog
                title={text`Copy to the library`}
                value={background.title}
                onDone={async (name) => {
                    if (name !== null) await send('backgrounds.copyToSystem', { file: background.file, name });
                    answer();
                }}
            />
        ));
    const remove = (files: readonly string[], inChat: boolean) =>
        ask((answer) => (
            <DeleteDialog
                count={files.length}
                title={files.length === 1 ? byFile().get(files[0]!)?.title : undefined}
                chat={inChat}
                onDone={async (confirmed, deleteFile) => {
                    if (confirmed)
                        for (const file of files) await send('backgrounds.delete', { file, chat: inChat, deleteFile });
                    answer();
                }}
            />
        ));
    const chooseFolders = async (
        title: Text,
        checked: readonly string[],
        onChosen: (ids: string[]) => Promise<void>,
    ) => {
        const folders = view()?.folders ?? [];
        if (folders.length === 0) throw text`Create a folder first.`;
        await ask((answer) => (
            <FoldersDialog
                title={title}
                folders={folders}
                checked={checked}
                onDone={async (ids) => {
                    if (ids !== null) await onChosen(ids);
                    answer();
                }}
            />
        ));
    };
    const newFolder = () =>
        ask((answer) => (
            <NameDialog
                title={text`New folder`}
                value={'' as Data}
                onDone={async (name) => {
                    if (name !== null) await send('backgrounds.folders.create', { name });
                    answer();
                }}
            />
        ));
    const renameFolder = (target: Folder) =>
        ask((answer) => (
            <NameDialog
                title={text`Rename folder`}
                value={target.name}
                onDone={async (name) => {
                    if (name !== null && name !== target.name)
                        await send('backgrounds.folders.rename', { id: target.id, name });
                    answer();
                }}
            />
        ));
    const deleteFolder = (target: Folder) =>
        ask((answer) => (
            <Confirm
                title={text`Delete folder`}
                question={text`Delete the folder *${target.name}*? Its backgrounds are kept.`}
                confirm={text`Delete`}
                onDone={async (confirmed) => {
                    if (confirmed) {
                        await send('backgrounds.folders.delete', { id: target.id });
                        if (folder() === target.id) setFolder(ALL);
                    }
                    answer();
                }}
            />
        ));

    const systemActions = (file: string): MenuAction[] => {
        const background = byFile().get(file);
        if (background === undefined) return [];
        return [
            { label: text`Rename…`, icon: 'edit', onPress: () => rename(background) },
            {
                label: text`Folders…`,
                onPress: () =>
                    chooseFolders(text`Folders of ${background.title}`, background.folders, (ids) =>
                        send('backgrounds.folders.set', { file, folders: ids }),
                    ),
            },
            { label: text`Delete…`, icon: 'delete', tone: 'danger', onPress: () => remove([file], false) },
        ];
    };
    const chatActions = (file: string): MenuAction[] => {
        const background = byFile().get(file);
        if (background === undefined) return [];
        return [
            { label: text`Copy to the library…`, icon: 'copy', onPress: () => copyToLibrary(background) },
            { label: text`Delete…`, icon: 'delete', tone: 'danger', onPress: () => remove([file], true) },
        ];
    };
    const bulkActions = (picked: readonly string[]): MenuAction[] => {
        const open = shownFolder();
        return [
            {
                label: text`Add to folder…`,
                onPress: () =>
                    chooseFolders(text`Add to folders`, [], (ids) =>
                        send('backgrounds.folders.add', { files: [...picked], folders: ids }),
                    ),
            },
            ...(open === null
                ? []
                : [
                      {
                          label: text`Remove from ${open.name}`,
                          onPress: () => send('backgrounds.folders.remove', { files: [...picked], folder: open.id }),
                      },
                  ]),
            { label: text`Delete…`, icon: 'delete', tone: 'danger', onPress: () => remove(picked, false) },
        ];
    };
    const folderOptions = (): SelectOption[] => [
        { value: ALL, label: text`All` },
        ...(view()?.folders ?? []).map((each) => ({ value: each.id, label: text`${each.name}` })),
    ];
    const folderActions = (): MenuAction[] => {
        const open = shownFolder();
        return [
            { label: text`New folder…`, icon: 'add', onPress: newFolder },
            ...(open === null
                ? []
                : [
                      {
                          label: text`Rename folder…`,
                          icon: 'edit',
                          onPress: () => renameFolder(open),
                      } satisfies MenuAction,
                      {
                          label: text`Delete folder…`,
                          icon: 'delete',
                          tone: 'danger',
                          onPress: () => deleteFolder(open),
                      } satisfies MenuAction,
                  ]),
        ];
    };
    const options = () => view()?.options;
    const apply = (file: string) => send('backgrounds.select', { file });

    const library = (): Child => (
        <PictureGrid
            label={text`Library`}
            items={system().map((each) => each.file)}
            item={itemOf}
            current={view()?.selected}
            onOpen={apply}
            actions={systemActions}
            bulk={bulkActions}
            header={
                <Row>
                    <Select
                        label={text`Show`}
                        value={shownFolder()?.id ?? ALL}
                        options={folderOptions()}
                        onChange={(next) => {
                            setFolder(next);
                        }}
                    />
                    <MenuButton label={text`Folders`} icon="menu" iconOnly items={folderActions()} />
                </Row>
            }
        />
    );
    const chatImages = (): Child => (
        <Show
            when={view()?.chat !== null}
            fallback={<Note text={text`Open a tab with messages to add a background there.`} />}
        >
            <PictureGrid
                label={text`Images used here`}
                items={chat().map((each) => each.file)}
                item={itemOf}
                current={view()?.selected}
                onOpen={apply}
                actions={chatActions}
            />
        </Show>
    );

    return (
        <Page
            title={text`Backgrounds`}
            actions={
                <Row>
                    <Button label={text`Auto-select`} onPress={autoSelect} />
                    <Button label={text`Add background`} icon="add" onPress={upload} />
                    <Show when={view()?.selectedAtTop}>
                        <Button
                            label={text`Unset background`}
                            icon="clear"
                            onPress={() => send('backgrounds.unset', { field: 'name' })}
                        />
                    </Show>
                </Row>
            }
            status={
                <Show when={busy() ?? notice()}>
                    {(said) => <Status tone={busy() === null ? 'warning' : 'busy'} text={said()} />}
                </Show>
            }
        >
            <Stack>
                {props.levels}
                <Row>
                    <Select
                        label={text`Fit`}
                        value={options()?.fitting ?? 'classic'}
                        options={FITTING_OPTIONS}
                        onChange={(fitting) => send('backgrounds.options', { fitting: fitting as Fitting })}
                    />
                    <Select
                        label={text`Sort`}
                        value={options()?.sortOrder ?? 'az'}
                        options={SORT_OPTIONS}
                        onChange={(sortOrder) => send('backgrounds.options', { sortOrder: sortOrder as SortOrder })}
                    />
                    {props.thumbnailSize}
                </Row>
                <TextField
                    label={text`Search`}
                    kind="search"
                    value={search()}
                    onChange={(typed) => {
                        setSearch(typed);
                    }}
                />
                <Tabs
                    label={text`Backgrounds`}
                    tabs={[
                        { id: 'system', label: text`Library` },
                        { id: 'chat', label: text`Images used here` },
                    ]}
                    selected={shelf()}
                    onSelect={(id) => setShelf(id as Shelf)}
                    panel={(id) => (id === 'chat' ? chatImages() : library())}
                />
            </Stack>
            {shownDialog()}
        </Page>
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

function Confirm(props: { title: Text; question: Text; confirm: Text; onDone: (confirmed: boolean) => Promise<void> }) {
    return (
        <Dialog
            title={props.title}
            onClose={() => void props.onDone(false)}
            actions={[
                <Button label={props.confirm} icon="delete" tone="danger" onPress={() => props.onDone(true)} />,
                <Button label={text`Cancel`} onPress={() => props.onDone(false)} />,
            ]}
        >
            <Note text={props.question} />
        </Dialog>
    );
}

// Asks to delete `count` backgrounds (`title`: the one's); a chat's may also have their files deleted.
function DeleteDialog(props: {
    count: number;
    title: Data | undefined;
    chat: boolean;
    onDone: (confirmed: boolean, deleteFile: boolean) => Promise<void>;
}) {
    const [deleteFile, setDeleteFile] = createSignal(true);
    const question = () =>
        props.title === undefined
            ? text`Delete ${props.count} backgrounds? This can’t be undone.`
            : text`Delete *${props.title}*? This can’t be undone.`;
    return (
        <Dialog
            title={text`Delete backgrounds`}
            onClose={() => void props.onDone(false, false)}
            actions={[
                <Button
                    label={text`Delete`}
                    icon="delete"
                    tone="danger"
                    onPress={() => props.onDone(true, props.chat && deleteFile())}
                />,
                <Button label={text`Cancel`} onPress={() => props.onDone(false, false)} />,
            ]}
        >
            <Note text={question()} />
            <Show when={props.chat}>
                <Checkbox
                    label={text`Also delete the file`}
                    value={deleteFile()}
                    onChange={(next) => {
                        setDeleteFile(next);
                    }}
                />
            </Show>
        </Dialog>
    );
}

function FoldersDialog(props: {
    title: Text;
    folders: readonly Folder[];
    checked: readonly string[];
    onDone: (ids: string[] | null) => Promise<void>;
}) {
    const [chosen, setChosen] = createSignal<readonly string[]>(props.checked);
    return (
        <Dialog
            title={props.title}
            onClose={() => void props.onDone(null)}
            actions={[
                <Button label={text`Save`} icon="save" tone="primary" onPress={() => props.onDone([...chosen()])} />,
                <Button label={text`Cancel`} onPress={() => props.onDone(null)} />,
            ]}
        >
            <Stack>
                {props.folders.map((each) => (
                    <Checkbox
                        label={text`${each.name}`}
                        value={chosen().includes(each.id)}
                        onChange={(on) => {
                            setChosen(on ? [...chosen(), each.id] : chosen().filter((id) => id !== each.id));
                        }}
                    />
                ))}
            </Stack>
        </Dialog>
    );
}
