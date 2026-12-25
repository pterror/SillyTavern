import { For, Show, createEffect, createSignal, createStore, flush, onCleanup, onSettled, reconcile } from 'solid-js';
import { useUi } from '@st/page/context';
import { InlineTags } from '@st/page/tags';
import { Name } from '@st/page/name';
import { Select } from '@st/page/select';
import type { BrowserView, OldPage, Row } from './types.ts';
import type { RowActions } from './Actions.tsx';

export function createBrowser() {
    const [state, setState] = createStore<{ view: BrowserView }>({
        view: { rows: [], page: 1, size: 25, total: 0, approximate: false },
    });
    const [busy, setBusy] = createSignal(false);
    const [error, setError] = createSignal('');
    return {
        view: () => state.view,
        busy,
        error,
        loading(loading: boolean, reason = '') {
            setBusy(loading);
            setError(reason);
        },
        async show(view: BrowserView) {
            flush(() => {
                setState(reconcile({ view }, 'id'));
                setBusy(false);
                setError('');
            });
        },
    };
}

type Browser = ReturnType<typeof createBrowser>;
type Props = { browser: Browser; old: OldPage };

export function BrowserRows(props: { browser: Browser; actions?: RowActions; host?: HTMLElement | undefined }) {
    const { t } = useUi();
    createEffect(
        () => props.actions?.state.view().selecting === true,
        (selecting) => {
            props.host?.classList.toggle('group_overlay_mode_select', selecting);
            props.host?.classList.toggle('bulk_select', selecting);
        },
    );
    onCleanup(() => props.host?.classList.remove('group_overlay_mode_select', 'bulk_select'));
    return (
        <>
            <Show when={props.browser.error()}>{(message) => <p role="alert">{message()}</p>}</Show>
            <For each={props.browser.view().rows}>{(row) => <BrowserRow row={row} actions={props.actions} />}</For>
            <Show when={props.browser.view().rows.length === 0 && !props.browser.busy()}>
                <div class="text_block empty_block">
                    <i class="fa-solid fa-dragon fa-4x" aria-hidden="true" />
                    <h1>{t('Here be dragons')}</h1>
                    <p>{t('There are no items to display.')}</p>
                </div>
            </Show>
        </>
    );
}

// Breadcrumbs: "All characters", or "All characters › <folder>" while the list shows a folder. Backspace with focus in `list` goes back, and so does
// Escape while nothing is selected.
export function FolderLocation(props: {
    browser: Browser;
    old: OldPage;
    actions?: RowActions | undefined;
    list?: HTMLElement | undefined;
}) {
    const { t, commands } = useUi();
    const folder = () => props.browser.view().folder;
    onSettled(() => {
        if (!props.list) return;
        const back = {
            category: t('Characters'),
            icon: 'fa-arrow-left',
            run: () => {
                props.old.leaveFolder();
            },
        };
        return commands.register(
            [
                {
                    ...back,
                    id: 'characters.leaveFolder',
                    label: t('Back to all characters'),
                    keys: ['Backspace'],
                    when: () => folder() !== undefined,
                },
                {
                    ...back,
                    id: 'characters.leaveFolderOnEscape',
                    label: t('Back to all characters'),
                    keys: ['Escape'],
                    hidden: true,
                    when: () => folder() !== undefined && (props.actions?.state.view().count ?? 0) === 0,
                },
            ],
            { target: props.list },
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
                                    onClick={() => props.old.leaveFolder()}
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

function BrowserRow(props: { row: Row; actions?: RowActions | undefined }) {
    const { t } = useUi();
    // A folder with members shows their collage as a group does; one without keeps the folder icon.
    const collage = () =>
        props.row.type === 'group' || (props.row.type === 'folder' && (props.row.groupAvatar?.images.length ?? 0) > 0);
    const selected = () => props.actions?.state.selected(props.row.entity) === true;
    const choosing = () => props.actions?.state.view().selecting === true;
    // `permanent`: Ctrl, Alt, Cmd or middle button.
    const click = (shift: boolean, permanent = false) => {
        if (!props.actions || props.actions.state.busy() || props.row.damaged) return;
        if (choosing()) {
            if (props.row.type === 'character') props.actions.old.toggle(props.row.entity, props.row.position, shift);
        } else {
            void props.actions.state.run(() =>
                props.actions!.old.activate(props.row.type, props.row.entity, permanent),
            );
        }
    };
    const held = (event: MouseEvent | KeyboardEvent) => event.ctrlKey || event.altKey || event.metaKey;
    const activate = (event: KeyboardEvent & { currentTarget: HTMLDivElement }) => {
        if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        if (props.actions) {
            event.stopPropagation();
            click(event.shiftKey, held(event));
        } else event.currentTarget.click();
    };
    return (
        <div
            class={[
                'entity_block flex-container wide100p alignitemsflexstart name-style-scope',
                {
                    character_select: props.row.type === 'character',
                    group_select: props.row.type === 'group',
                    bogus_folder_select: props.row.type === 'folder',
                    is_fav: props.row.favorite,
                    character_selected: selected(),
                    disabled: choosing() && (props.row.type !== 'character' || props.row.damaged),
                },
            ]}

            data-avatar={props.row.type === 'character' ? props.row.entity : undefined}
            data-grid={props.row.type === 'group' ? props.row.entity : undefined}
            data-id={props.row.type === 'group' ? props.row.entity : undefined}
            data-folder-case={props.row.type === 'folder' ? props.row.entity : undefined}
            data-search-result-id={props.row.id}
            data-list-position={props.row.position}
            role="listitem"
            tabindex={0}
            onKeyDown={activate}
            onClick={
                props.actions
                    ? (event) => {
                          event.stopPropagation();
                          click(event.shiftKey, held(event));
                      }
                    : undefined
            }
            onAuxClick={
                props.actions
                    ? (event) => {
                          if (event.button !== 1) return;
                          event.stopPropagation();
                          click(false, true);
                      }
                    : undefined
            }
            onContextMenu={
                props.actions
                    ? (event) => {
                          if (props.row.type !== 'character' || props.row.damaged) return;
                          event.preventDefault();
                          event.stopPropagation();
                          if (props.actions!.state.busy()) return;
                          const wasChoosing = choosing();
                          const wasSelected = selected();
                          if (!wasChoosing) props.actions!.old.mode(true);
                          if (!wasSelected) props.actions!.old.toggle(props.row.entity, props.row.position, false);
                          props.actions!.menu(
                              {
                                  getBoundingClientRect: () => ({
                                      left: event.clientX,
                                      right: event.clientX,
                                      top: event.clientY,
                                      bottom: event.clientY,
                                  }),
                              },
                              {
                                  character: props.row.entity,
                                  leave: () => {
                                      if (!wasChoosing) props.actions!.old.mode(false);
                                      else if (!wasSelected)
                                          props.actions!.old.toggle(props.row.entity, props.row.position, false);
                                  },
                              },
                          );
                      }
                    : undefined
            }
            aria-label={
                props.row.type === 'folder'
                    ? `${t('Folder')} ${props.row.name}, ${props.row.count} ${t('characters and groups')}`
                    : props.row.name
            }
        >
            <Show when={choosing() && props.row.type === 'character' && !props.row.damaged}>
                <input
                    type="checkbox"
                    class="bulk_select_checkbox"
                    checked={selected()}
                    aria-label={`${t('Select')} ${props.row.name}`}
                    disabled={props.actions?.state.busy()}
                    onClick={(event) => event.stopPropagation()}
                    onChange={() => props.actions?.old.toggle(props.row.entity, props.row.position, false)}
                />
            </Show>
            <div
                class={
                    props.row.damaged
                        ? 'missing-avatar fa-solid fa-user-slash'
                        : !collage()
                          ? 'avatar'
                          : props.row.groupAvatar?.images.length === 0
                            ? 'missing-avatar fa-solid fa-user-slash'
                            : props.row.groupAvatar?.custom === true
                              ? 'avatar'
                              : `avatar avatar_collage collage_${props.row.groupAvatar?.images.length ?? 0}`
                }
                title={
                    props.row.type === 'character' ? `${props.row.name}\nFile: ${props.row.filename}` : props.row.name
                }
            >
                <Show when={props.row.type === 'character' && !props.row.damaged}>
                    <img src={props.row.image} alt={props.row.name} loading="lazy" />
                </Show>
                <Show when={collage()}>
                    <For each={props.row.groupAvatar?.images ?? []}>
                        {(image, index) => (
                            <img class={`img_${index() + 1}`} src={image} alt={props.row.name} loading="lazy" />
                        )}
                    </For>
                </Show>
                <Show when={props.row.type === 'folder' && !collage()}>
                    <i
                        class={`bogus_folder_icon fa-solid fa-xl ${props.row.open === true ? 'fa-folder-open' : 'fa-folder-closed'}`}
                        aria-hidden="true"
                    />
                </Show>
            </div>
            <div
                class={[
                    'flex-container wide100pLess70px',
                    {
                        character_select_container: props.row.type !== 'group',
                        group_select_container: props.row.type === 'group',
                    },
                ]}
            >
                <div class={['wide100p character_name_block', { group_name_block: props.row.type === 'group' }]}>
                    <span class="ch_name" title={props.row.name}>
                        <Show when={props.row.thing !== ''} fallback={props.row.name}>
                            <Name named={{ thing: props.row.thing, text: props.row.name, labelKind: 'name' }} />
                        </Show>
                    </span>
                    <Show when={props.row.type === 'character'}>
                        <small class="ch_additional_info ch_add_placeholder">+++</small>
                        <small
                            class={[
                                'ch_additional_info character_version',
                                {
                                    displayNone:
                                        (props.row.auxiliary === 'creator'
                                            ? (props.row.creator ?? '')
                                            : props.row.version) === '',
                                },
                            ]}
                        >
                            {props.row.auxiliary === 'creator' ? props.row.creator : props.row.version}
                        </small>
                        <small class="ch_additional_info ch_avatar_url">{props.row.filename}</small>
                    </Show>
                    <Show when={props.row.type !== 'character' && !props.row.damaged}>
                        <small
                            class={[
                                'ch_additional_info',
                                {
                                    group_select_counter: props.row.type === 'group',
                                    bogus_folder_counter: props.row.type === 'folder',
                                },
                            ]}
                        >
                            {props.row.count}
                        </small>
                    </Show>
                </div>
                <Show when={props.row.type === 'group' && !props.row.damaged}>
                    <small class="character_name_block_sub_line">{t('in this group')}</small>
                </Show>
                <Show when={props.row.type !== 'folder'}>
                    <i
                        class={
                            props.row.type === 'character'
                                ? 'ch_fav_icon fa-solid fa-star'
                                : 'group_fav_icon fa-solid fa-star'
                        }
                        style={{ display: 'none' }}
                        aria-hidden="true"
                    />
                    <input class="ch_fav" value={String(props.row.favorite)} hidden />
                    <Show when={props.row.damaged}>
                        <div class="ch_description">
                            {props.row.type === 'group'
                                ? t("This group is damaged and can't be read.")
                                : t("This character is damaged and can't be read.")}
                        </div>
                    </Show>
                    <Show when={props.row.type === 'character' && !props.row.damaged}>
                        <div class={['ch_description', { displayNone: props.row.description === '' }]}>
                            {props.row.description}
                        </div>
                    </Show>
                    <Show when={props.row.type === 'group' && !props.row.damaged}>
                        <div class="group_select_block_list ch_description">
                            <For each={props.row.members}>
                                {(member, index) => (
                                    <>
                                        {index() > 0 ? ', ' : ''}
                                        <Show when={member.thing !== ''} fallback={member.text}>
                                            <Name named={member} />
                                        </Show>
                                    </>
                                )}
                            </For>
                        </div>
                    </Show>
                    <InlineTags tags={props.row.tags} />
                </Show>
            </div>
        </div>
    );
}

export function BrowserPagination(
    props: Props & { id?: string; label?: string | undefined; sizes?: readonly number[] | undefined },
) {
    const { t } = useUi();
    const view = () => props.browser.view();
    const [error, setError] = createSignal('');
    const act = async (operation: () => Promise<void>) => {
        try {
            setError('');
            await operation();
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : String(reason));
        }
    };
    return (
        <div class="paginationjs st-character-pagination">
            <div class="paginationjs-pages">
                <ul>
                    <li class={['paginationjs-prev J-paginationjs-prev', { disabled: view().page <= 1 }]}>
                        <button
                            type="button"
                            aria-label={t('Previous page')}
                            disabled={props.browser.busy() || view().page <= 1}
                            onClick={() => void act(() => props.old.page(view().page - 1))}
                        >
                            ‹
                        </button>
                    </li>
                    <li
                        class={[
                            'paginationjs-next J-paginationjs-next',
                            { disabled: view().page * view().size >= view().total },
                        ]}
                    >
                        <button
                            type="button"
                            aria-label={t('Next page')}
                            disabled={props.browser.busy() || view().page * view().size >= view().total}
                            onClick={() => void act(() => props.old.page(view().page + 1))}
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
                id={props.id ?? 'character-page-size'}
                class="text_pole"
                label={t(props.label ?? 'Characters per page')}
                value={String(view().size)}
                options={(props.sizes ?? [10, 25, 50, 100, 250, 500, 1000]).map((size) => ({
                    value: String(size),
                    label: String(size),
                }))}
                onChange={(value) => {
                    void act(() => props.old.size(Number(value)));
                }}
            />
            <Show when={error()}>{(message) => <p role="alert">{message()}</p>}</Show>
        </div>
    );
}
