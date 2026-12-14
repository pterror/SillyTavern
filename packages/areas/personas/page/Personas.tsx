import { For, Show, createEffect, createMemo, createSignal, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { POSITIONS, ROLES, SORT_ORDERS, TILE_SIZE, VIEW } from '../protocol.ts';
import type { actions, Backup, Crop, Fields, Persona, PersonasView, SortOrder } from '../protocol.ts';
import type { Payload } from '@st/protocol';
import { classes } from '@st/page/classes';
import { useTab, useUi } from '@st/page/context';
import type { Tab } from '@st/page/context';
import { ask } from '@st/page/dialog';
import { LevelName } from '@st/page/level';
import { Name } from '@st/page/name';
import { TextBox, createTextBox } from '@st/page/text-box';
import type { TextBoxPorts } from '@st/page/text-box';

type Actions = typeof actions;

// What the page asks of the old page: its image cropper (`crop`, null when cancelled), its conversion of an image the
// browser can't draw, its attribution of the chat's user messages to the persona in use, and its text box's reader,
// editor and count for the description of the persona `persona` names, whose macros are filled in with it as `{{user}}`.
export type OldPage = {
    crop(image: string, crop: Crop | null): Promise<{ crop: Crop | null } | null>;
    imageFile(file: File): Promise<File>;
    attributeMessages(): Promise<void>;
    textPorts(persona: () => string): Omit<TextBoxPorts, 'changed'>;
    // Opens the text box's text in the expanded editor, which shows each change in it and `changed`.
    expand(state: ReturnType<typeof createTextBox>, changed: (text: string) => void, persona: string): void;
};

const POSITION_LABELS: [number, string][] = [
    [POSITIONS.none, 'None (disabled)'],
    [POSITIONS.inPrompt, 'In Story String / Prompt Manager'],
    [POSITIONS.topOfNote, 'Top of Author’s Note'],
    [POSITIONS.bottomOfNote, 'Bottom of Author’s Note'],
    [POSITIONS.atDepth, 'In-chat @ Depth'],
];
const ROLE_LABELS: [number, string][] = [
    [ROLES.system, 'System'],
    [ROLES.user, 'User'],
    [ROLES.assistant, 'Assistant'],
];
const SORT_LABELS: Record<SortOrder, string> = { az: 'A-Z', za: 'Z-A' };

type GridLayout = { width: number; columns: number; gap: number };

const layoutOf = (grid: HTMLElement): GridLayout => {
    const style = getComputedStyle(grid);
    return {
        width: grid.clientWidth,
        columns: style.gridTemplateColumns.split(' ').length,
        gap: Number.parseFloat(style.columnGap),
    };
};

// The tile size within `TILE_SIZE` at which `layout`'s width holds `columns` tiles: null for one column, the list's
// own layout; undefined when no size does.
function tileSizeFor(layout: GridLayout, columns: number): number | null | undefined {
    if (columns < 1) return undefined;
    if (columns === 1) return null;
    const widest = Math.min(TILE_SIZE.max, Math.floor((layout.width - (columns - 1) * layout.gap) / columns));
    const fits = Math.floor((layout.width + layout.gap) / (widest + layout.gap));
    return widest >= TILE_SIZE.min && fits === columns ? widest : undefined;
}

function download({ fileName, json }: Backup) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    link.download = fileName;
    link.click();
    URL.revokeObjectURL(link.href);
}

// The personas page: the personas, one of them open to edit (the one in use until another is opened), and the one in use
// as the tab's level range resolves it, picked at its top.
// `levels`: the level slider that states the range. `worlds`: the names of the user's worlds, a persona's lore;
// `openWorld` opens one in the Worlds page. `openUsageStats`: opens the usage stats of every chat with `open`, answering
// why it couldn't, or null.
export function Personas(props: {
    old: OldPage;
    levels: JSX.Element;
    worlds: () => string[];
    openWorld: (world: string) => void;
    openUsageStats: (open: Tab['openPage']) => Promise<string | null>;
}) {
    const { t } = useUi();
    const { client, openPage } = useTab();
    const view = client.view<PersonasView>(VIEW);
    const [search, setSearch] = createSignal('');
    const [notice, setNotice] = createSignal<string | null>(null);

    const act = async <T extends keyof Actions>(type: T, payload: Payload<Actions, T>, file?: File) => {
        setNotice(null);
        const result = await client.send(type, payload, file);
        if (!result.ok) setNotice(result.error);
        return result;
    };

    const shown = createMemo(() => {
        const words = search().trim().toLowerCase();
        return (view()?.personas ?? []).filter(
            (p) =>
                words === '' ||
                p.name.text.toLowerCase().includes(words) ||
                p.title.toLowerCase().includes(words) ||
                p.description.toLowerCase().includes(words),
        );
    });
    const find = (avatar: string | null | undefined) => view()?.personas.find((p) => p.avatar === avatar) ?? null;
    const opened = createMemo(() => find(view()?.open));
    const inUse = createMemo(() => find(view()?.inUse.avatar));
    const open = (persona: Persona) => void act('personas.view', { open: persona.avatar });
    const edit = (persona: Persona, fields: Fields) => act('personas.edit', { avatar: persona.avatar, fields });

    const create = async () => {
        const name = await ask({ kind: 'input', message: t('Enter a name for this persona:'), value: '' }, t);
        if (name !== null && name.trim() !== '') void act('personas.create', { name });
    };
    const upload = async (input: HTMLInputElement, avatar: string | null) => {
        const file = input.files?.[0];
        input.value = '';
        if (!file) return;
        const image = await props.old.imageFile(file);
        if (avatar !== null) {
            void act('personas.upload', { avatar }, image);
            return;
        }
        const name = await ask({ kind: 'input', message: t('Enter a name for this persona:'), value: '' }, t);
        if (name !== null && name.trim() !== '') void act('personas.upload', { name }, image);
    };
    const rename = async (persona: Persona) => {
        const name = await ask({ kind: 'input', message: t('Rename Persona'), value: persona.name.text }, t);
        if (name !== null && name.trim() !== '' && name !== persona.name.text) void edit(persona, { name });
    };
    const retitle = async (persona: Persona) => {
        const title = await ask(
            { kind: 'input', message: t('Persona Title (optional, display only)'), value: persona.title },
            t,
        );
        if (title !== null && title !== persona.title) void edit(persona, { title });
    };
    const crop = async (persona: Persona) => {
        const chosen = await props.old.crop(persona.image, persona.crop);
        if (chosen) void act('personas.crop', { avatar: persona.avatar, crop: chosen.crop });
    };
    const duplicate = async (persona: Persona) => {
        const answer = await ask({ kind: 'confirm', message: t('Duplicate Persona'), detail: persona.name.text }, t);
        if (answer) void act('personas.duplicate', { avatar: persona.avatar });
    };
    const remove = async (persona: Persona) => {
        const answer = await ask(
            {
                kind: 'confirm',
                message: t('Delete Persona'),
                detail: t('This permanently deletes the persona and its image.'),
            },
            t,
        );
        if (answer) void act('personas.delete', { avatar: persona.avatar });
    };
    const backup = async () => {
        const done = await act('personas.backup', {});
        if (done.ok && done.outcome !== undefined) download(done.outcome as Backup);
    };
    const restore = async (input: HTMLInputElement) => {
        const file = input.files?.[0];
        input.value = '';
        if (!file) return;
        let backup: unknown;
        try {
            backup = JSON.parse(await file.text()) as unknown;
        } catch {
            setNotice(t('That isn’t a backup of personas.'));
            return;
        }
        const done = await act('personas.restore', { backup });
        const skipped = done.ok ? ((done.outcome as { skipped: string[] } | undefined)?.skipped ?? []) : [];
        if (skipped.length > 0) setNotice(`${t('Already here, so not restored:')} ${skipped.join(', ')}`);
    };
    const usageStats = async () => {
        const rejected = await props.openUsageStats(openPage);
        if (rejected !== null) setNotice(rejected);
    };

    let list: HTMLDivElement | undefined;
    const [laidOut, setLaidOut] = createSignal<GridLayout | null>(null);
    const measure = () => setLaidOut(list && list.getClientRects().length > 0 ? layoutOf(list) : null);
    onSettled(() => {
        const resized = new ResizeObserver(measure);
        if (list) resized.observe(list);
        return () => resized.disconnect();
    });
    // A new tile size changes the columns, not the list's size.
    createEffect(
        () => view()?.options.tileSize,
        () => void measure(),
    );
    // The tile size that lays out `step` more columns than the list shows now; undefined when none does.
    const steppedSize = (step: number) => {
        const layout = laidOut();
        return layout === null ? undefined : tileSizeFor(layout, layout.columns + step);
    };
    const stepColumns = (step: number) => {
        const tileSize = steppedSize(step);
        if (tileSize !== undefined) void act('personas.options', { tileSize });
    };
    const tileSize = () => view()?.options.tileSize ?? null;
    const tiled = () => (laidOut()?.columns ?? 1) > 1;

    const Row = (row: { persona: Persona }) => (
        <div
            class={classes('persona-row', {
                'persona-in-use': view()?.inUse.avatar === row.persona.avatar,
                'persona-open': view()?.open === row.persona.avatar,
            })}
            aria-current={view()?.open === row.persona.avatar ? 'true' : undefined}
            data-avatar={row.persona.avatar}
            role="button"
            tabindex="0"
            onClick={() => open(row.persona)}
            onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    open(row.persona);
                }
            }}
        >
            <img class="persona-image" src={row.persona.thumbnail} alt="" loading="lazy" />
            <div class="persona-text">
                <div class="persona-name">
                    <Name named={row.persona.name} />
                    <Show when={row.persona.title}>
                        <small class="persona-title">{row.persona.title}</small>
                    </Show>
                </div>
                <div class="persona-description">{row.persona.preview}</div>
            </div>
        </div>
    );

    const Editor = (editor: { persona: Persona }) => {
        const persona = () => editor.persona;
        // The description as the server holds it, shown again as it changes there; what is typed is written through.
        const description = createTextBox(persona().description);
        createEffect(
            () => persona().description,
            (text) => {
                if (text !== description.read()) description.show(text);
            },
        );
        const writeDescription = (text: string) => {
            const avatar = persona().avatar;
            client.write('personas.edit', `description:${avatar}`, { avatar, fields: { description: text } });
        };
        return (
            <div class="persona-editor" data-avatar={persona().avatar}>
                <div class="persona-editor-head">
                    <img class="persona-image" src={persona().thumbnail} alt="" />
                    <h4 class="persona-name">
                        <Name named={persona().name} />
                    </h4>
                    <Show
                        when={view()?.inUse.avatar === persona().avatar && view()?.inUse.atTop}
                        fallback={
                            <button
                                type="button"
                                class="menu_button menu_button_icon persona-use"
                                title={t('Use this persona at the slider’s top level')}
                                onClick={() => void act('personas.use', { avatar: persona().avatar })}
                            >
                                <i class="fa-solid fa-user-check" />
                                <span>{t('Use')}</span>
                            </button>
                        }
                    >
                        <span class="persona-in-use-mark">{t('In use')}</span>
                    </Show>
                    <div class="persona-buttons">
                        <button
                            type="button"
                            class="menu_button fa-solid fa-pencil"
                            title={t('Rename the persona')}
                            onClick={() => void rename(persona())}
                        />
                        <button
                            type="button"
                            class="menu_button fa-solid fa-heading"
                            title={t('Set the persona’s title, shown beside its name')}
                            onClick={() => void retitle(persona())}
                        />
                        <label class="menu_button fa-solid fa-image" title={t('Change the persona’s image')}>
                            <input
                                type="file"
                                accept="image/*"
                                hidden
                                onChange={(event) => void upload(event.currentTarget, persona().avatar)}
                            />
                        </label>
                        <button
                            type="button"
                            class="menu_button fa-solid fa-crop-simple"
                            title={t('Crop the persona’s image')}
                            onClick={() => void crop(persona())}
                        />
                        <button
                            type="button"
                            class="menu_button fa-solid fa-clone"
                            title={t('Duplicate the persona')}
                            onClick={() => void duplicate(persona())}
                        />
                        <button
                            type="button"
                            class="menu_button fa-solid fa-skull danger-button"
                            title={t('Delete the persona')}
                            onClick={() => void remove(persona())}
                        />
                    </div>
                </div>
                <div class="persona-field">
                    <span class="persona-field-head">
                        {t('Persona Description')}
                        <button
                            type="button"
                            class="fa-solid fa-maximize right_menu_button"
                            title={t('Expand the editor')}
                            aria-label={t('Expand the editor')}
                            onClick={() => props.old.expand(description, writeDescription, persona().avatar)}
                        />
                    </span>
                    <div class="text_box persona-description-box">
                        <TextBox
                            state={description}
                            placeholder={t('Example: [{{user}} is a 28-year-old Romanian cat girl.]')}
                            old={{ ...props.old.textPorts(() => persona().avatar), changed: writeDescription }}
                        />
                    </div>
                </div>
                <div class="persona-fields">
                    <label class="persona-field">
                        <span>{t('Position')}</span>
                        <select
                            class="text_pole"
                            value={String(persona().position)}
                            onChange={(event) =>
                                void edit(persona(), {
                                    position: Number(event.currentTarget.value) as Fields['position'] & number,
                                })
                            }
                        >
                            <For each={POSITION_LABELS}>
                                {([value, label]) => <option value={String(value)}>{t(label)}</option>}
                            </For>
                        </select>
                    </label>
                    <Show when={persona().position === POSITIONS.atDepth}>
                        <label class="persona-field">
                            <span>{t('Depth:')}</span>
                            <input
                                class="text_pole"
                                type="number"
                                min="0"
                                max="9999"
                                step="1"
                                value={persona().depth}
                                onChange={(event) => {
                                    const input = event.currentTarget;
                                    const depth = Number(input.value);
                                    if (Number.isInteger(depth) && depth >= 0) void edit(persona(), { depth });
                                    else input.value = String(persona().depth);
                                }}
                            />
                        </label>
                        <label class="persona-field">
                            <span>{t('Role:')}</span>
                            <select
                                class="text_pole"
                                value={String(persona().role)}
                                onChange={(event) =>
                                    void edit(persona(), {
                                        role: Number(event.currentTarget.value) as Fields['role'] & number,
                                    })
                                }
                            >
                                <For each={ROLE_LABELS}>
                                    {([value, label]) => <option value={String(value)}>{t(label)}</option>}
                                </For>
                            </select>
                        </label>
                    </Show>
                    <label class="persona-field">
                        <span>{t('Persona Lore')}</span>
                        <select
                            class="text_pole persona-lorebook"
                            value={persona().lorebook}
                            onChange={(event) => void edit(persona(), { lorebook: event.currentTarget.value })}
                        >
                            <option value="">{t('None')}</option>
                            <For each={props.worlds()}>{(world) => <option value={world}>{world}</option>}</For>
                        </select>
                    </label>
                    <Show when={persona().lorebook}>
                        <button
                            type="button"
                            class="menu_button menu_button_icon"
                            title={t('Open the persona’s world')}
                            onClick={() => props.openWorld(persona().lorebook)}
                        >
                            <i class="fa-solid fa-book-atlas" />
                        </button>
                    </Show>
                </div>
            </div>
        );
    };

    return (
        <div
            class={classes('personas-page', { 'personas-grid': tiled() })}
            style={tileSize() === null ? {} : { '--persona-tile-size': `${tileSize()}px` }}
        >
            <div class="personas-header">
                <h3 class="margin0">
                    <span>{t('Personas')}</span>
                </h3>
                <span class="expander" />
                <button
                    type="button"
                    class="menu_button menu_button_icon"
                    title={t('Open the usage stats of every chat')}
                    onClick={() => void usageStats()}
                >
                    <i class="fa-solid fa-ranking-star" />
                    <span>{t('Usage Stats')}</span>
                </button>
                <button
                    type="button"
                    class="menu_button menu_button_icon"
                    title={t('Back up the personas to a file')}
                    onClick={() => void backup()}
                >
                    <i class="fa-solid fa-file-export" />
                    <span>{t('Backup')}</span>
                </button>
                <label class="menu_button menu_button_icon" title={t('Restore personas from a backup file')}>
                    <i class="fa-solid fa-file-import" />
                    <span>{t('Restore')}</span>
                    <input type="file" accept=".json" hidden onChange={(event) => void restore(event.currentTarget)} />
                </label>
            </div>
            {props.levels}
            <div class="personas-in-use-level">
                <Show when={view()?.inUse.level} fallback={<span>{t('No persona is in use at these levels.')}</span>}>
                    {(level) => (
                        <span>
                            <Show when={inUse()}>
                                {(persona) => (
                                    <button
                                        type="button"
                                        class="personas-in-use-name"
                                        title={t('Open the persona in use')}
                                        onClick={() => open(persona())}
                                    >
                                        <Name named={persona().name} />
                                    </button>
                                )}
                            </Show>{' '}
                            {t('Stated at')} <LevelName level={level()} />
                        </span>
                    )}
                </Show>
                <Show when={view()?.inUse.atTop}>
                    <button
                        type="button"
                        class="menu_button menu_button_icon personas-unset"
                        title={t('Take back the persona this level states')}
                        onClick={() => void act('personas.unset', {})}
                    >
                        <i class="fa-solid fa-xmark" />
                        <span>{t('Unset persona')}</span>
                    </button>
                </Show>
                <Show when={view()?.chat === true && inUse() !== null}>
                    <button
                        type="button"
                        class="menu_button fa-solid fa-sync"
                        title={t('Attribute every user message of this chat to the persona in use')}
                        onClick={() => void props.old.attributeMessages()}
                    />
                </Show>
            </div>
            <Show when={view()?.inUse.missing}>
                <div class="personas-notice" role="status">
                    {t('The persona these levels name is gone.')}
                </div>
            </Show>
            <Show when={notice()}>
                {(text) => (
                    <div class="personas-notice" role="status">
                        {text()}
                    </div>
                )}
            </Show>
            <div class="personas-columns">
                <div class="personas-list-column">
                    <div class="personas-tools">
                        <button
                            type="button"
                            class="menu_button menu_button_icon"
                            title={t('Create a persona with the default image')}
                            onClick={() => void create()}
                        >
                            <i class="fa-solid fa-person-circle-question" />
                            <span>{t('Create')}</span>
                        </button>
                        <label class="menu_button menu_button_icon" title={t('Create a persona from an image')}>
                            <i class="fa-solid fa-upload" />
                            <input
                                type="file"
                                accept="image/*"
                                hidden
                                onChange={(event) => void upload(event.currentTarget, null)}
                            />
                        </label>
                        <input
                            class="text_pole flex1 margin0"
                            type="search"
                            placeholder={t('Search…')}
                            value={search()}
                            onInput={(event) => setSearch(event.currentTarget.value)}
                        />
                        <select
                            class="personas-sort text_pole margin0"
                            title={t('Sort')}
                            value={view()?.options.sortOrder ?? 'az'}
                            onChange={(event) => {
                                const select = event.currentTarget;
                                void act('personas.options', { sortOrder: select.value as SortOrder }).then(
                                    (done) => done.ok || (select.value = view()?.options.sortOrder ?? 'az'),
                                );
                            }}
                        >
                            <For each={SORT_ORDERS}>
                                {(order) => <option value={order}>{t(SORT_LABELS[order])}</option>}
                            </For>
                        </select>
                        <button
                            type="button"
                            class="menu_button menu_button_icon"
                            title={t('Smaller thumbnails')}
                            disabled={steppedSize(1) === undefined}
                            onClick={() => stepColumns(1)}
                        >
                            <i class="fa-solid fa-minus" />
                        </button>
                        <button
                            type="button"
                            class="menu_button menu_button_icon"
                            title={t('Larger thumbnails')}
                            disabled={steppedSize(-1) === undefined}
                            onClick={() => stepColumns(-1)}
                        >
                            <i class="fa-solid fa-plus" />
                        </button>
                    </div>
                    <div class="personas-list" ref={(element: HTMLDivElement) => (list = element)}>
                        <For each={shown()}>{(persona) => <Row persona={persona} />}</For>
                    </div>
                </div>
                <div class="personas-open-column">
                    <Show when={opened()}>{(persona) => <Editor persona={persona()} />}</Show>
                </div>
            </div>
        </div>
    );
}
