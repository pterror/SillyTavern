import { For, Show, createMemo, createSignal, onSettled } from 'solid-js';
import type { Accessor } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { VIEW, TILE_SIZE, FITTINGS, SORT_ORDERS } from '../protocol.ts';
import type { actions } from '../protocol.ts';
import type { Background, BackgroundsView, Folder } from '../protocol.ts';
import type { Payload } from '@st/protocol';
import type { Client } from '@st/page/client';
import { classes } from '@st/page/classes';
import { useTab, useUi } from '@st/page/context';
import { ask } from '@st/page/dialog';

type Actions = typeof actions;

async function pickByModel(
    client: Client,
    view: Accessor<BackgroundsView | undefined>,
    quietPrompt: (prompt: string) => Promise<string>,
    t: (text: string) => string,
): Promise<string | null> {
    const titles = (view()?.system ?? []).map((b) => b.title).filter((title) => title.length > 0);
    if (titles.length === 0) return t('No backgrounds. Add images to the backgrounds folder.');
    const reply = await quietPrompt(AUTO_PROMPT + titles.map((title) => `- ${title}`).join('\n'));
    const result = await client.send('backgrounds.pickByTitle', { reply });
    return result.ok ? null : result.error;
}

export type BackgroundsOptions = {
    quietPrompt: (prompt: string) => Promise<string>;
};

const AUTO_PROMPT =
    'Ignore previous instructions and choose a location ONLY from the provided list that is the most suitable for the current scene. Do not output any other text:\n';

const FITTING_LABELS: Record<(typeof FITTINGS)[number], string> = {
    classic: 'Classic',
    cover: 'Cover',
    contain: 'Contain',
    stretch: 'Stretch',
    center: 'Center',
};
const SORT_LABELS: Record<(typeof SORT_ORDERS)[number], string> = {
    az: 'A-Z',
    za: 'Z-A',
    newest: 'Newest',
    oldest: 'Oldest',
};

type GridLayout = { width: number; columns: number; gap: number };

const layoutOf = (grid: HTMLElement): GridLayout => {
    const style = getComputedStyle(grid);
    return {
        width: grid.clientWidth,
        columns: style.gridTemplateColumns.split(' ').length,
        gap: Number.parseFloat(style.columnGap),
    };
};

type VideoConverter = (input: { buffer: Uint8Array; name: string }) => Promise<ArrayBuffer | Uint8Array>;

type Shelf = 'system' | 'chat';

// Shows settings resolved within the tab's level range; edits write at the top of that range.
// `levels`: the level slider element that sets the range.
export function Backgrounds(props: { options: BackgroundsOptions; levels: JSX.Element }) {
    const { t } = useUi();
    const { id, client } = useTab();
    const view = client.view<BackgroundsView>(VIEW);
    const [shelf, setShelf] = createSignal<Shelf>('system');
    const [search, setSearch] = createSignal('');
    const [folder, setFolder] = createSignal<string | null>(null);
    const [ticking, setTicking] = createSignal(false);
    const [ticked, setTicked] = createSignal<ReadonlySet<string>>(new Set());
    const [notice, setNotice] = createSignal<string | null>(null);
    const [busy, setBusy] = createSignal<string | null>(null);

    const act = async <T extends keyof Actions>(type: T, payload: Payload<Actions, T>, file?: File) => {
        setNotice(null);
        const result = await client.send(type, payload, file);
        if (!result.ok) setNotice(result.error);
        return result.ok;
    };

    const matches = (b: { title: string }) => b.title.toLowerCase().includes(search().trim().toLowerCase());
    const openFolder = createMemo(() => view()?.folders.find((f) => f.id === folder()) ?? null);
    const activeFolder = () => openFolder()?.id ?? null;
    const system = createMemo(() => {
        const open = activeFolder();
        return (view()?.system ?? []).filter((b) => (open === null || b.folders.includes(open)) && matches(b));
    });
    const chatBackgrounds = createMemo(() => (view()?.chat ?? []).filter(matches));
    const folders = createMemo(() =>
        (view()?.folders ?? []).filter((f) => f.name.toLowerCase().includes(search().trim().toLowerCase())),
    );
    const isSelected = (background: Background) => view()?.selected === background.file;

    const setTick = (file: string, on: boolean) => {
        const next = new Set(ticked());
        if (on) next.add(file);
        else next.delete(file);
        setTicked(next);
    };
    const stopTicking = () => {
        setTicking(false);
        setTicked(new Set<string>());
    };

    const pick = (background: Background, chat: boolean) => {
        if (ticking() && !chat) {
            setTick(background.file, !ticked().has(background.file));
            return;
        }
        void act('backgrounds.select', { file: background.file });
    };

    const rename = async (background: Background) => {
        const name = await ask({ kind: 'input', message: t('Background name'), value: background.title }, t);
        if (name !== null && name !== background.title) void act('backgrounds.rename', { file: background.file, name });
    };

    const remove = async (background: Background, chat: boolean) => {
        const answer = await ask(
            {
                kind: 'confirm',
                message: t('Delete background?'),
                ...(chat ? { checkbox: { label: t('Also delete the file'), checked: true } } : {}),
            },
            t,
        );
        if (answer) void act('backgrounds.delete', { file: background.file, chat, deleteFile: chat && answer.checked });
    };

    const copyToSystem = async (background: Background) => {
        const name = await ask({ kind: 'input', message: t('Background name'), value: background.title }, t);
        if (name !== null) void act('backgrounds.copyToSystem', { file: background.file, name });
    };

    const chooseFolders = (message: string, checked: (f: Folder) => boolean) => {
        const list = view()?.folders ?? [];
        if (list.length === 0) {
            setNotice(t('Create a folder first'));
            return Promise.resolve(null);
        }
        return ask(
            { kind: 'choose', message, options: list.map((f) => ({ id: f.id, label: f.name, checked: checked(f) })) },
            t,
        );
    };

    const assignFolders = async (background: Background) => {
        const chosen = await chooseFolders(t('Folders'), (f) => background.folders.includes(f.id));
        if (chosen !== null) void act('backgrounds.folders.set', { file: background.file, folders: chosen });
    };

    const addTickedToFolders = async () => {
        const chosen = await chooseFolders(t('Add to folders'), () => false);
        if (chosen === null || chosen.length === 0) return;
        if (await act('backgrounds.folders.add', { files: [...ticked()], folders: chosen })) stopTicking();
    };

    const removeTickedFromFolder = async () => {
        const open = activeFolder();
        if (open === null) return;
        if (await act('backgrounds.folders.remove', { files: [...ticked()], folder: open })) stopTicking();
    };

    const createFolder = async () => {
        const name = await ask({ kind: 'input', message: t('Folder name'), value: '' }, t);
        if (name !== null) void act('backgrounds.folders.create', { name });
    };

    const renameFolder = async (target: Folder) => {
        const name = await ask({ kind: 'input', message: t('Folder name'), value: target.name }, t);
        if (name !== null && name !== target.name) void act('backgrounds.folders.rename', { id: target.id, name });
    };

    const deleteFolder = async (target: Folder) => {
        const answer = await ask(
            {
                kind: 'confirm',
                message: t('Delete folder “${0}”?').replace('${0}', target.name),
                detail: t('The images are kept.'),
            },
            t,
        );
        if (!answer) return;
        if (await act('backgrounds.folders.delete', { id: target.id })) {
            if (activeFolder() === target.id) setFolder(null);
        }
    };

    const upload = async (input: HTMLInputElement) => {
        const files = [...(input.files ?? [])].filter((f) => f.size > 0);
        input.value = '';
        for (const chosen of files) {
            const file = chosen.type.startsWith('video/') ? await videoAsImage(chosen) : chosen;
            if (file) await act('backgrounds.upload', { chat: shelf() === 'chat' }, file);
        }
    };

    const videoAsImage = async (video: File): Promise<File | null> => {
        const convert = (globalThis as { convertVideoToAnimatedWebp?: VideoConverter }).convertVideoToAnimatedWebp;
        if (!convert) {
            setNotice(
                t('Video backgrounds need an add-on') +
                    ': https://github.com/SillyTavern/Extension-VideoBackgroundLoader',
            );
            return null;
        }
        setBusy(t('Converting video… this can take several minutes.'));
        try {
            const converted = await convert({ buffer: new Uint8Array(await video.arrayBuffer()), name: video.name });
            return new File([new Uint8Array(converted)], video.name.replace(/\.[^/.]+$/, '.webp'), {
                type: 'image/webp',
            });
        } catch {
            setNotice(t('Couldn’t convert the video.'));
            return null;
        } finally {
            setBusy(null);
        }
    };

    const autoSelect = async () => {
        setBusy(t('Choosing a background…'));
        try {
            const rejected = await pickByModel(client, view, props.options.quietPrompt, t);
            if (rejected !== null) setNotice(rejected);
        } finally {
            setBusy(null);
        }
    };

    let systemList: HTMLDivElement | undefined;
    let chatList: HTMLDivElement | undefined;
    const [laidOut, setLaidOut] = createSignal<GridLayout | null>(null);
    const measureLayout = () => {
        const list = shelf() === 'chat' ? chatList : systemList;
        setLaidOut(list && list.getClientRects().length > 0 ? layoutOf(list) : null);
    };
    onSettled(() => {
        const resized = new ResizeObserver(measureLayout);
        for (const list of [systemList, chatList]) if (list) resized.observe(list);
        return () => resized.disconnect();
    });

    // Tile size giving `step` more columns than the current layout, or null if out of bounds.
    const steppedSize = (step: number) => {
        const layout = laidOut();
        if (layout === null) return null;
        const columns = layout.columns + step;
        if (columns < 1) return null;
        const size = Math.floor((layout.width - (columns - 1) * layout.gap) / columns);
        return size >= TILE_SIZE.min && size <= TILE_SIZE.max ? size : null;
    };
    const stepColumns = (step: number) => {
        const tileSize = steppedSize(step);
        if (tileSize !== null) void act('backgrounds.options', { tileSize });
    };

    const tileSize = () => view()?.options.tileSize ?? null;
    const [scrolled, setScrolled] = createSignal(false);
    let panels: HTMLDivElement | undefined;
    // Per-tab radio group name, so multiple Backgrounds tabs don't share one group.
    const shelfGroup = `bg_shelf_${id}`;

    return (
        <div
            class={classes('backgrounds-page', { 'bg-selection-mode': ticking(), 'in-folder-view': folder() !== null })}
            style={tileSize() === null ? {} : { '--bg-tile-size': `${tileSize()}px` }}
        >
            <div class="bg-header-fixed">
                <div class="bg-header-row-1">
                    <h3 class="margin0">
                        <span>{t('Backgrounds')}</span>
                    </h3>
                    <span class="expander" />
                    <select
                        class="background_fitting text_pole"
                        title={t('Fit')}
                        value={view()?.options.fitting ?? 'classic'}
                        onChange={(event) => {
                            const select = event.currentTarget;
                            void act('backgrounds.options', {
                                fitting: select.value as (typeof FITTINGS)[number],
                            }).then((ok) => ok || (select.value = view()?.options.fitting ?? 'classic'));
                        }}
                    >
                        <For each={FITTINGS}>
                            {(fitting) => <option value={fitting}>{t(FITTING_LABELS[fitting])}</option>}
                        </For>
                    </select>
                    <button
                        type="button"
                        class="auto_background menu_button menu_button_icon"
                        title={t('Pick a background that matches the chat')}
                        disabled={busy() !== null}
                        onClick={() => void autoSelect()}
                    >
                        <i class="fa-solid fa-wand-magic" />
                        <span>{t('Auto-select')}</span>
                    </button>
                    <button
                        type="button"
                        class="bg_add_folder_button menu_button menu_button_icon"
                        title={t('New Folder')}
                        onClick={() => void createFolder()}
                    >
                        <i class="fa-solid fa-folder-plus" />
                        <span>{t('New Folder')}</span>
                    </button>
                    <label class="add_background_button_top menu_button menu_button_icon" title={t('Add background')}>
                        <i class="fa-solid fa-upload" />
                        <span>{t('Add Background')}</span>
                        <input
                            type="file"
                            class="add_bg_button"
                            accept="image/*,video/*"
                            multiple
                            hidden
                            onChange={(event) => void upload(event.currentTarget)}
                        />
                    </label>
                </div>
                {props.levels}
                <Show when={view()?.selectedAtTop}>
                    <button
                        type="button"
                        class="bg_unset menu_button menu_button_icon"
                        title={t('Take back the background this level states')}
                        onClick={() => void act('backgrounds.unset', { field: 'name' })}
                    >
                        <i class="fa-solid fa-xmark" />
                        <span>{t('Unset background')}</span>
                    </button>
                </Show>
                <div class="bg-header-row-2">
                    <input
                        class="bg-filter text_pole"
                        type="search"
                        placeholder={t('Search…')}
                        value={search()}
                        onInput={(event) => setSearch(event.currentTarget.value)}
                    />
                    <select
                        class="bg-sort text_pole margin0"
                        title={t('Sort')}
                        value={view()?.options.sortOrder ?? 'az'}
                        onChange={(event) => {
                            const select = event.currentTarget;
                            void act('backgrounds.options', {
                                sortOrder: select.value as (typeof SORT_ORDERS)[number],
                            }).then((ok) => ok || (select.value = view()?.options.sortOrder ?? 'az'));
                        }}
                    >
                        <For each={SORT_ORDERS}>
                            {(order) => <option value={order}>{t(SORT_LABELS[order])}</option>}
                        </For>
                    </select>
                </div>
                <Show when={busy() ?? notice()}>
                    {(text) => (
                        <div class="bg_notice" role="status">
                            {text()}
                        </div>
                    )}
                </Show>
            </div>
            <div
                class="bg_tabs tab-container"
                ref={(element: HTMLDivElement) => (panels = element)}
                onScroll={() => setScrolled((panels?.scrollTop ?? 0) > 200)}
            >
                <label class="tab-title">
                    <input
                        type="radio"
                        class="invisible-radio"
                        name={shelfGroup}
                        value="system"
                        checked={shelf() === 'system'}
                        onChange={() => setShelf('system')}
                    />
                    <span>{t('Library')}</span>
                </label>
                <div class="bg_global_tab bg_tab_panel tab-contents">
                    <Show when={openFolder()}>
                        {(open) => (
                            <div class="bg_folder_breadcrumb">
                                <button
                                    type="button"
                                    class="bg_back_to_folders menu_button menu_button_icon"
                                    onClick={() => {
                                        stopTicking();
                                        setFolder(null);
                                    }}
                                >
                                    <i class="fa-solid fa-arrow-left" />
                                    <span>{t('Back')}</span>
                                </button>
                                <span class="bg_current_folder_name">{open().name}</span>
                                <span class="expander" />
                                <Show when={ticking() && ticked().size > 0}>
                                    {
                                        <button
                                            type="button"
                                            class="bg_folder_remove_selected_button menu_button menu_button_icon"
                                            title={t('Remove from folder')}
                                            onClick={() => void removeTickedFromFolder()}
                                        >
                                            <i class="fa-solid fa-folder-minus" />
                                            <span>{t('Remove from Folder')}</span>
                                        </button>
                                    }
                                </Show>
                            </div>
                        )}
                    </Show>
                    <Show when={activeFolder() === null}>
                        {
                            <div class="bg_list bg_folder_grid">
                                <For each={folders()}>
                                    {(target) => (
                                        <FolderTile
                                            folder={target}
                                            t={t}
                                            onOpen={(id) => {
                                                stopTicking();
                                                setFolder(id);
                                            }}
                                            onRename={(f) => void renameFolder(f)}
                                            onDelete={(f) => void deleteFolder(f)}
                                        />
                                    )}
                                </For>
                            </div>
                        }
                    </Show>
                    <div class="bg_menu_content bg_list" ref={(element: HTMLDivElement) => (systemList = element)}>
                        <For each={system()}>
                            {(background) => (
                                <Thumbnail
                                    background={background}
                                    chat={false}
                                    selected={isSelected(background)}
                                    ticked={ticked().has(background.file)}
                                    t={t}
                                    onPick={() => pick(background, false)}
                                    onAction={(action) => {
                                        if (action === 'edit') void rename(background);
                                        else if (action === 'delete') void remove(background, false);
                                        else if (action === 'folder') void assignFolders(background);
                                        else if (action === 'set-cover') {
                                            const open = activeFolder();
                                            if (open !== null)
                                                void act('backgrounds.folders.cover', {
                                                    id: open,
                                                    file: background.file,
                                                });
                                        }
                                    }}
                                />
                            )}
                        </For>
                    </div>
                </div>
                <label class="tab-title">
                    <input
                        type="radio"
                        class="invisible-radio"
                        name={shelfGroup}
                        value="chat"
                        checked={shelf() === 'chat'}
                        onChange={() => {
                            stopTicking();
                            setShelf('chat');
                        }}
                    />
                    <span>{t('Chat images')}</span>
                </label>
                <div class="bg_chat_tab bg_tab_panel tab-contents">
                    <div class="bg_custom_content bg_list" ref={(element: HTMLDivElement) => (chatList = element)}>
                        <For each={chatBackgrounds()}>
                            {(background) => (
                                <Thumbnail
                                    background={background}
                                    chat={true}
                                    selected={isSelected(background)}
                                    ticked={false}
                                    t={t}
                                    onPick={() => pick(background, true)}
                                    onAction={(action) => {
                                        if (action === 'copy') void copyToSystem(background);
                                        else if (action === 'delete') void remove(background, true);
                                    }}
                                />
                            )}
                        </For>
                    </div>
                    <Show when={view() !== undefined && view()?.chat === null}>
                        {
                            <div class="bg_chat_hint wide100p textAlignCenter">
                                <span>{t('Open a chat to add a background to it.')}</span>
                            </div>
                        }
                    </Show>
                </div>
                <div class="heading-controls">
                    <Show when={shelf() === 'system' && ticking() && ticked().size > 0}>
                        {
                            <button
                                type="button"
                                class="bg_group_add_to_folder_button menu_button menu_button_icon"
                                title={t('Add to folder')}
                                onClick={() => void addTickedToFolders()}
                            >
                                <i class="fa-solid fa-folder-tree" />
                                <span>{t('Add to Folder')}</span>
                            </button>
                        }
                    </Show>
                    <Show when={shelf() === 'system'}>
                        {
                            <button
                                type="button"
                                class={classes('bg_selection_mode_button menu_button menu_button_icon', {
                                    active: ticking(),
                                })}
                                title={t('Select backgrounds')}
                                onClick={() => (ticking() ? stopTicking() : setTicking(true))}
                            >
                                <i class="fa-solid fa-edit" />
                                <Show when={ticked().size > 0}>
                                    {<span class="bg_group_select_count">{` (${ticked().size})`}</span>}
                                </Show>
                            </button>
                        }
                    </Show>
                    <button
                        type="button"
                        class="bg_thumb_zoom_out menu_button menu_button_icon"
                        title={t('Smaller thumbnails')}
                        disabled={steppedSize(1) === null}
                        onClick={() => stepColumns(1)}
                    >
                        <i class="fa-solid fa-minus" />
                    </button>
                    <button
                        type="button"
                        class="bg_thumb_zoom_in menu_button menu_button_icon"
                        title={t('Larger thumbnails')}
                        disabled={steppedSize(-1) === null}
                        onClick={() => stepColumns(-1)}
                    >
                        <i class="fa-solid fa-plus" />
                    </button>
                </div>
            </div>
            <button
                type="button"
                class={classes('bg-scroll-top menu_button menu_button_icon', { visible: scrolled() })}
                title={t('Back to top')}
                onClick={() => panels?.scrollTo({ top: 0, behavior: 'smooth' })}
            >
                <i class="fa-solid fa-chevron-up" aria-hidden="true" />
            </button>
        </div>
    );
}

type ThumbnailAction = 'copy' | 'edit' | 'delete' | 'folder' | 'set-cover';

const THUMBNAIL_BUTTONS: { action: ThumbnailAction; icon: string; title: string }[] = [
    { action: 'copy', icon: 'jg-copy fa-file-arrow-up', title: 'Copy to global' },
    { action: 'edit', icon: 'jg-edit fa-pen-to-square', title: 'Rename' },
    { action: 'delete', icon: 'jg-delete danger-button fa-trash-can', title: 'Delete' },
    { action: 'folder', icon: 'jg-folder fa-folder', title: 'Add to folder' },
    { action: 'set-cover', icon: 'jg-set-cover fa-image', title: 'Set as folder cover' },
];

const buttonClass = (icon: string) => `jg-button fa-solid fa-fw pointer ${icon}`;

function Thumbnail(props: {
    background: Background;
    chat: boolean;
    selected: boolean;
    ticked: boolean;
    t: (text: string) => string;
    onPick: (event: MouseEvent) => void;
    onAction: (action: ThumbnailAction) => void;
}) {
    const [menuOpen, setMenuOpen] = createSignal(false);
    const isVideo = () => /\.mp4$/i.test(props.background.file);
    return (
        <div
            class={classes('bg_example flex-container', {
                'selected-background': props.selected,
                'folder-group-selected': props.ticked,
                'mobile-menu-open': menuOpen(),
            })}
            tabindex={0}
            title={props.background.title}
            bgfile={props.background.file}
            custom={String(props.chat)}
            animated={String(props.background.animated)}
            onClick={(event) => props.onPick(event)}
            onFocusOut={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setMenuOpen(false);
            }}
        >
            <div
                class="thumbnail-clipper"
                style={{
                    ...(props.background.color !== null ? { 'background-color': props.background.color } : {}),
                    ...(isVideo() ? {} : { 'background-image': `url("${props.background.thumbnail}")` }),
                }}
            >
                <Show when={isVideo()}>
                    {<video src={props.background.url} muted preload="metadata" class="thumbnail-still" />}
                </Show>
                <div class="BGSampleTitle">{props.background.title}</div>
            </div>
            <div
                class="mobile-only-menu-toggle"
                onClick={(event) => {
                    event.stopPropagation();
                    setMenuOpen(!menuOpen());
                }}
            >
                <i class="fa-solid fa-ellipsis-vertical" />
            </div>
            <div class="jg-menu">
                <For each={THUMBNAIL_BUTTONS}>
                    {({ action, icon, title: label }) => {
                        const buttonClasses = buttonClass(icon);
                        return (
                            <div
                                class={buttonClasses}
                                data-action={action}
                                title={props.t(label)}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    props.onAction(action);
                                }}
                            />
                        );
                    }}
                </For>
            </div>
        </div>
    );
}

function FolderTile(props: {
    folder: Folder;
    t: (text: string) => string;
    onOpen: (id: string) => void;
    onRename: (folder: Folder) => void;
    onDelete: (folder: Folder) => void;
}) {
    const [menuOpen, setMenuOpen] = createSignal(false);
    return (
        <div
            class={classes('bg_folder_tile', { 'mobile-menu-open': menuOpen() })}
            tabindex={0}
            data-folder-id={props.folder.id}
            onClick={() => props.onOpen(props.folder.id)}
        >
            <div
                class="bg_folder_tile_cover"
                style={props.folder.cover !== null ? { 'background-image': `url("${props.folder.cover}")` } : {}}
            />
            <div class="bg_folder_tile_overlay">
                <i class="fa-solid fa-folder" />
                <span class="bg_folder_tile_name">{props.folder.name}</span>
            </div>
            <div
                class="mobile-only-menu-toggle"
                onClick={(event) => {
                    event.stopPropagation();
                    setMenuOpen(!menuOpen());
                }}
            >
                <i class="fa-solid fa-ellipsis-vertical" />
            </div>
            <div class="bg_folder_tile_menu jg-menu">
                <div
                    class="jg-button fa-solid fa-pen-to-square fa-fw pointer"
                    data-action="rename-folder"
                    title={props.t('Rename folder')}
                    onClick={(event) => {
                        event.stopPropagation();
                        props.onRename(props.folder);
                    }}
                />
                <div
                    class="jg-button danger-button fa-solid fa-trash-can fa-fw pointer"
                    data-action="delete-folder"
                    title={props.t('Delete folder')}
                    onClick={(event) => {
                        event.stopPropagation();
                        props.onDelete(props.folder);
                    }}
                />
            </div>
        </div>
    );
}
