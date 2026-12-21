import { For, Show, createSignal } from 'solid-js';
import { useUi } from '@st/page/context';
import { Name } from '@st/page/name';
import { InlineTags } from '@st/page/tags';
import type { createBrowser } from './Browser.tsx';
import type { RowActions } from './Actions.tsx';
import type { MemberPorts, MemberAction, Row } from './types.ts';

const BACK_ICON = 'fa-right-from-bracket fa-flip-horizontal';

// Group editor rows: while the list is selecting, a click toggles a character row; a click opens a folder row.
export function GroupRows(props: {
    browser: ReturnType<typeof createBrowser>;
    actions?: RowActions | undefined;
    old: MemberPorts;
}) {
    return (
        <>
            <Show when={props.browser.error()}>{(message) => <p role="alert">{message()}</p>}</Show>
            <For each={props.browser.view().rows}>
                {(row) =>
                    row.type === 'folder' ? (
                        <FolderRow row={row} actions={props.actions} />
                    ) : (
                        <GroupRow row={row} actions={props.actions} old={props.old} />
                    )
                }
            </For>
        </>
    );
}

function FolderRow(props: { row: Row; actions?: RowActions | undefined }) {
    const { t } = useUi();
    const back = () => props.row.entity === 'none';
    const open = () => {
        if (props.actions) void props.actions.state.run(() => props.actions!.old.activate('folder', props.row.entity));
    };
    return (
        <div
            class={['group_member bogus_folder_select', { bogus_folder_select_back: back() }]}
            data-folder-case={props.row.entity}
            data-search-result-id={props.row.id}
            data-list-position={props.row.position}
            role="button"
            tabindex={0}
            aria-label={
                back()
                    ? t('Go back')
                    : `${t('Folder')} ${props.row.name}, ${props.row.count} ${t('characters and groups')}`
            }
            onClick={open}
            onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                open();
            }}
        >
            <div class="avatar">
                <i
                    class={`bogus_folder_icon fa-solid fa-xl ${back() ? BACK_ICON : props.row.open === true ? 'fa-folder-open' : 'fa-folder-closed'}`}
                    aria-hidden="true"
                />
            </div>
            <div class="group_member_name">
                <span class="ch_name">{props.row.name}</span>
                <Show when={!back()}>
                    <small class="ch_additional_info bogus_folder_counter">{props.row.count}</small>
                </Show>
            </div>
        </div>
    );
}

function GroupRow(props: { row: Row; actions?: RowActions | undefined; old: MemberPorts }) {
    const { t } = useUi();
    const [pending, setPending] = createSignal(false);
    const [error, setError] = createSignal('');
    const choosing = () => props.actions?.state.view().selecting === true;
    const selected = () => props.actions?.state.selected(props.row.entity) === true;
    const toggle = (shift: boolean) => {
        if (props.actions && !props.actions.state.busy())
            props.actions.old.toggle(props.row.entity, props.row.position, shift);
    };
    const act = async (action: MemberAction) => {
        if (pending()) return;
        setPending(true);
        setError('');
        try {
            await props.old.action(props.row.entity, action);
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : String(reason));
        } finally {
            setPending(false);
        }
    };
    const action = (name: MemberAction, title: string, icon: string) => (
        <button
            type="button"
            data-action={name}
            title={t(title)}
            aria-label={t(title)}
            class={`right_menu_button fa-solid ${icon}`}
            disabled={pending() || choosing()}
            onClick={(event) => {
                event.stopPropagation();
                void act(name);
            }}
        />
    );
    return (
        <div
            class={[
                'group_member name-style-scope',
                {
                    is_fav: props.row.favorite,
                    disabled: props.row.member?.disabled,
                    is_queued: (props.row.member?.queue ?? 0) > 1,
                    is_active: props.row.member?.queue === 1,
                    character_selected: selected(),
                },
            ]}
            data-id={props.row.entity}
            data-avatar={props.row.entity}
            data-search-result-id={props.row.id}
            data-list-position={props.row.position}
            onClick={(event) => {
                if (choosing()) toggle(event.shiftKey);
            }}
        >
            <Show when={choosing()}>
                <input
                    type="checkbox"
                    class="bulk_select_checkbox"
                    checked={selected()}
                    aria-label={`${t('Select')} ${props.row.name}`}
                    disabled={props.actions?.state.busy()}
                    onClick={(event) => event.stopPropagation()}
                    onChange={() => toggle(false)}
                />
            </Show>
            <div class="avatar">
                <img src={props.row.image} title={props.row.entity} alt={props.row.name} loading="lazy" />
            </div>
            <div class="group_member_name">
                <div class="character_name_block">
                    <span class="ch_name">
                        <Show when={props.row.thing !== ''} fallback={props.row.name}>
                            <Name named={{ thing: props.row.thing, text: props.row.name, labelKind: 'name' }} />
                        </Show>
                    </span>
                    <Show
                        when={
                            (props.row.auxiliary === 'creator' ? (props.row.creator ?? '') : props.row.version) !== ''
                        }
                    >
                        <small class="ch_additional_info character_version">
                            {props.row.auxiliary === 'creator' ? props.row.creator : props.row.version}
                        </small>
                    </Show>
                </div>
                <InlineTags tags={props.row.tags} />
                <Show when={error()}>{(message) => <p role="alert">{message()}</p>}</Show>
            </div>
            <input class="ch_fav" value={String(props.row.favorite)} hidden />
            <div class="queue_position">{(props.row.member?.queue ?? 0) > 0 ? props.row.member?.queue : ''}</div>
            <div class="group_member_icon">
                <Show when={props.row.member?.existingGroup === true}>
                    {action(
                        'disable',
                        'Temporarily disable automatic replies from this character',
                        'fa-lg fa-comment-slash',
                    )}
                    {action('enable', 'Enable automatic replies from this character', 'fa-lg fa-comment-slash')}
                    {action('speak', 'Trigger a message from this character', 'fa-lg fa-comment')}
                </Show>
                <div class="flexFlowColumn flex-container">
                    {action('up', 'Move up', 'fa-chevron-up')}
                    {action('down', 'Move down', 'fa-chevron-down')}
                </div>
                {action('view', 'View character card', 'fa-xl fa-image-portrait')}
                {action('remove', 'Remove from group', 'fa-xl fa-xmark')}
                {action('add', 'Add to group', 'fa-xl fa-plus')}
            </div>
        </div>
    );
}
