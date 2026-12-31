import { For, Show, createSignal, onSettled } from 'solid-js';
import { useUi } from '@st/page/context';
import { InlineTags } from '@st/page/tags';
import { Name } from '@st/page/name';
import { Select } from '@st/page/select';
import { PAGE_SIZES } from '../protocol.ts';
import type { Browser, PagePorts, Row } from './types.ts';
import { elementId } from './controls.ts';
import type { RowActions } from './Actions.tsx';

export function BrowserRows(props: { rows: readonly Row[]; busy: boolean; actions: RowActions }) {
    const { t } = useUi();
    return (
        <>
            <For each={props.rows}>{(row) => <BrowserRow row={row} actions={props.actions} />}</For>
            <Show when={props.rows.length === 0 && !props.busy}>
                <div class="text_block empty_block">
                    <i class="fa-solid fa-dragon fa-4x" aria-hidden="true" />
                    <h1>{t('Here be dragons')}</h1>
                    <p>{t('There are no items to display.')}</p>
                </div>
            </Show>
        </>
    );
}

// "All characters", or "All characters › <folder>" while the list shows a folder. With focus in `list`, Backspace goes
// back, and so does Escape while nothing is selected.
export function FolderLocation(props: {
    browser: Browser;
    ports: PagePorts;
    actions: RowActions;
    list: () => HTMLElement | undefined;
}) {
    const { t, commands } = useUi();
    const folder = () => props.browser.view().folder;
    onSettled(() => {
        const target = props.list();
        if (!target) return;
        const back = {
            category: t('Characters'),
            icon: 'fa-arrow-left',
            run: () => {
                props.ports.leaveFolder();
            },
        };
        return commands.register(
            [
                {
                    ...back,
                    id: 'characters.leaveFolder',
                    label: t('Back to all characters'),
                    keys: ['Backspace'],
                    when: () => folder() !== null,
                },
                {
                    ...back,
                    id: 'characters.leaveFolderOnEscape',
                    label: t('Back to all characters'),
                    keys: ['Escape'],
                    hidden: true,
                    when: () => folder() !== null && props.actions.state.view().count === 0,
                },
            ],
            { target },
        );
    });
    // Drawn in and out of a folder, one line high either way, so entering or leaving one never moves the list.
    return (
        <nav class="st-folder-location" aria-label={t('Breadcrumbs')}>
            <ol>
                <Show
                    when={folder()}
                    fallback={
                        <li class="st-folder-location-current" aria-current="location">
                            {t('All characters')}
                        </li>
                    }
                >
                    {(shown) => (
                        <>
                            <li>
                                <button
                                    type="button"
                                    class="st-folder-location-back"
                                    onClick={() => props.ports.leaveFolder()}
                                >
                                    {t('All characters')}
                                </button>
                            </li>
                            {/* The ellipsis only hides the end visually; the whole name stays in the text. */}
                            <li class="st-folder-location-current" aria-current="location">
                                <span class="st-folder-location-separator" aria-hidden="true">
                                    ›
                                </span>
                                <Show when={shown().thing !== ''} fallback={shown().name}>
                                    <Name named={{ thing: shown().thing, text: shown().name, labelKind: 'name' }} />
                                </Show>
                            </li>
                        </>
                    )}
                </Show>
            </ol>
        </nav>
    );
}

const pointAt = ({ clientX, clientY }: MouseEvent) => ({
    getBoundingClientRect: () => ({ left: clientX, right: clientX, top: clientY, bottom: clientY }),
});

function BrowserRow(props: { row: Row; actions: RowActions }) {
    const { t } = useUi();
    const state = () => props.actions.state;
    const ports = () => props.actions.ports;
    const collage = () => props.row.collage;
    const isCharacter = () => props.row.type === 'character';
    const selected = () => state().selected(props.row.entity);
    const choosing = () => state().view().selecting;
    const toggle = (shift = false) => {
        ports().toggle(props.row.entity, props.row.position, shift);
    };
    // `permanent`: Ctrl, Alt, Cmd or middle button.
    const click = (shift: boolean, permanent: boolean) => {
        if (state().busy() || props.row.damaged) return;
        if (!choosing()) void state().run(() => ports().activate(props.row.type, props.row.entity, permanent));
        else if (isCharacter()) toggle(shift);
    };
    const held = (event: MouseEvent | KeyboardEvent) => event.ctrlKey || event.altKey || event.metaKey;
    // While the menu that is open is this row's: it is drawn as a row pointed at is.
    const [hasMenu, setHasMenu] = createSignal(false);
    const openMenu = (event: MouseEvent) => {
        if (!isCharacter() || props.row.damaged) return;
        event.preventDefault();
        event.stopPropagation();
        if (state().busy()) return;
        // As in a file manager: on a row of what is selected the menu is about all of that, else about the row alone.
        // Opening it selects nothing.
        const { count, approximate } = state().view();
        if (selected() && (count !== 1 || approximate)) {
            props.actions.menu(pointAt(event));
            return;
        }
        setHasMenu(true);
        props.actions.menu(pointAt(event), {
            character: props.row.entity,
            alone: !selected(),
            closed: () => void setHasMenu(false),
        });
    };
    return (
        <div
            class={[
                'entity_block flex-container wide100p alignitemsflexstart name-style-scope',
                {
                    character_select: isCharacter(),
                    bogus_folder_select: !isCharacter(),
                    is_fav: props.row.favorite,
                    character_selected: selected(),
                    menu_open: hasMenu(),
                    disabled: choosing() && (!isCharacter() || props.row.damaged),
                },
            ]}
            data-avatar={isCharacter() ? props.row.entity : undefined}
            data-character-card={isCharacter() && !props.row.damaged ? props.row.entity : undefined}
            data-folder-case={isCharacter() ? undefined : props.row.entity}
            data-search-result-id={props.row.id}
            data-list-position={props.row.position}
            role="listitem"
            tabindex={0}
            onKeyDown={(event) => {
                if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return;
                event.preventDefault();
                event.stopPropagation();
                click(event.shiftKey, held(event));
            }}
            onClick={(event) => {
                event.stopPropagation();
                click(event.shiftKey, held(event));
            }}
            onAuxClick={(event) => {
                if (event.button !== 1) return;
                event.stopPropagation();
                click(false, true);
            }}
            onContextMenu={openMenu}
            aria-label={
                isCharacter()
                    ? props.row.name
                    : `${t('Folder')} ${props.row.name}, ${props.row.count} ${t('characters')}`
            }
        >
            <Show when={choosing() && props.row.type === 'character' && !props.row.damaged}>
                <input
                    type="checkbox"
                    class="bulk_select_checkbox"
                    checked={selected()}
                    aria-label={`${t('Select')} ${props.row.name}`}
                    disabled={state().busy()}
                    onClick={(event) => event.stopPropagation()}
                    onChange={() => toggle()}
                />
            </Show>
            <div
                class={
                    props.row.damaged
                        ? 'missing-avatar fa-solid fa-user-slash'
                        : collage().length === 0
                          ? 'avatar'
                          : `avatar avatar_collage collage_${collage().length}`
                }
                title={
                    props.row.damaged
                        ? `${props.row.name}\nFile: ${props.row.file}`
                        : isCharacter()
                          ? undefined
                          : props.row.name
                }
            >
                <Show when={props.row.type === 'character' && !props.row.damaged}>
                    <img src={props.row.image} alt={props.row.name} loading="lazy" />
                </Show>
                <For each={collage()}>
                    {(image, index) => (
                        <img class={`img_${index() + 1}`} src={image} alt={props.row.name} loading="lazy" />
                    )}
                </For>
                <Show when={props.row.type === 'folder' && collage().length === 0}>
                    <i
                        class={`bogus_folder_icon fa-solid fa-xl ${props.row.open ? 'fa-folder-open' : 'fa-folder-closed'}`}
                        aria-hidden="true"
                    />
                </Show>
            </div>
            <div class="flex-container wide100pLess70px character_select_container">
                <div class="wide100p character_name_block">
                    <span class="ch_name" title={isCharacter() && !props.row.damaged ? undefined : props.row.name}>
                        <Show when={props.row.thing !== ''} fallback={props.row.name}>
                            <Name named={{ thing: props.row.thing, text: props.row.name, labelKind: 'name' }} />
                        </Show>
                    </span>
                    <Show when={props.row.type === 'character'}>
                        <small class="ch_additional_info ch_add_placeholder">+++</small>
                        <small
                            class={[
                                'ch_additional_info character_version',
                                { displayNone: props.row.auxiliary === '' },
                            ]}
                        >
                            {props.row.auxiliary}
                        </small>
                    </Show>
                    <Show when={props.row.type === 'folder'}>
                        <small class="ch_additional_info bogus_folder_counter">{props.row.count}</small>
                    </Show>
                </div>
                <Show when={props.row.type === 'character'}>
                    <i class="ch_fav_icon fa-solid fa-star" style={{ display: 'none' }} aria-hidden="true" />
                    <input class="ch_fav" value={String(props.row.favorite)} hidden />
                    <Show when={props.row.damaged}>
                        <div class="ch_description">{t("This character is damaged and can't be read.")}</div>
                    </Show>
                    <Show when={!props.row.damaged}>
                        <div class={['ch_description', { displayNone: props.row.description === '' }]}>
                            {props.row.description}
                        </div>
                    </Show>
                    <InlineTags tags={props.row.tags} />
                </Show>
            </div>
        </div>
    );
}

export function BrowserPagination(props: { browser: Browser; ports: PagePorts; idPrefix: string }) {
    const { t } = useUi();
    const view = () => props.browser.view();
    const isFirst = () => view().page <= 1;
    const isLast = () => view().page * view().size >= view().total;
    return (
        <div class="paginationjs st-character-pagination">
            <div class="paginationjs-pages">
                <ul>
                    <li class={['paginationjs-prev J-paginationjs-prev', { disabled: isFirst() }]}>
                        <button
                            type="button"
                            aria-label={t('Previous page')}
                            disabled={props.browser.busy() || isFirst()}
                            onClick={() => props.ports.page(view().page - 1)}
                        >
                            ‹
                        </button>
                    </li>
                    <li class={['paginationjs-next J-paginationjs-next', { disabled: isLast() }]}>
                        <button
                            type="button"
                            aria-label={t('Next page')}
                            disabled={props.browser.busy() || isLast()}
                            onClick={() => props.ports.page(view().page + 1)}
                        >
                            ›
                        </button>
                    </li>
                </ul>
            </div>
            <div class="paginationjs-nav J-paginationjs-nav" aria-live="polite">
                {view().total === 0 ? 0 : (view().page - 1) * view().size + 1}-
                {Math.min(view().page * view().size, view().total)} .. {view().approximate ? '~' : ''}
                {view().total}
            </div>
            <Select
                id={elementId(props.idPrefix, 'character-page-size')}
                class="text_pole"
                label={t('Characters per page')}
                value={String(view().size)}
                options={PAGE_SIZES.map((size) => ({ value: String(size), label: String(size) }))}
                onChange={(value) => props.ports.size(Number(value))}
            />
        </div>
    );
}
