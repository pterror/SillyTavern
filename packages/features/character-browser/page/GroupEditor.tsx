import { For, Show, createSignal, flush } from 'solid-js';
import { useUi } from '@st/page/context';
import { Select } from '@st/page/select';
import { elementSetup } from '@st/page/element';
import type { JSX } from '@solidjs/web';
import { GroupConnections } from './GroupConnections.tsx';

export type GroupSettings = {
    name: string;
    activation_strategy: number;
    generation_mode: number;
    generation_mode_join_prefix: string;
    generation_mode_join_suffix: string;
    allow_self_responses: boolean;
    auto_mode_delay: number;
    fav: boolean;
};
export type GroupEditorView = GroupSettings & {
    session: number;
    id: string | null;
    members: number;
    auto: boolean;
    customAvatar: boolean;
    avatar: { images: string[]; custom: boolean };
    missing: string[];
    lore: string;
    media: 'global' | 'allow' | 'forbid';
    mediaGlobal: boolean;
    activeChat: boolean;
};
export type GroupEditorPorts = {
    text: (element: HTMLTextAreaElement) => (() => void) | undefined;
    change: (patch: Partial<GroupSettings>) => Promise<void>;
    auto: (enabled: boolean) => void;
    action: (action: 'create' | 'delete' | 'scenario' | 'restore' | 'crop' | 'back' | 'openLore') => Promise<void>;
    lore: (name: string) => Promise<void>;
    media: (value: 'global' | 'allow' | 'forbid') => Promise<void>;
    upload: (file: File) => Promise<void>;
    removeMissing: (id: string, avatar: string) => Promise<void>;
};
export function createGroupEditor() {
    const [view, setView] = createSignal<GroupEditorView | null>(null);
    return {
        view,
        show: (value: GroupEditorView) => flush(() => setView(value)),
        showLore: (lore: string) => flush(() => setView((current) => (current === null ? null : { ...current, lore }))),
    };
}

type EditorProps = {
    state: ReturnType<typeof createGroupEditor>;
    old: GroupEditorPorts;
    tags: () => JSX.Element;
    worlds: () => string[];
};
export function GroupEditor(props: EditorProps) {
    return (
        <For each={props.state.view() === null ? [] : [props.state.view()!.session]}>{() => <Editor {...props} />}</For>
    );
}

function Editor(props: EditorProps) {
    const { t } = useUi();
    const [busy, setBusy] = createSignal(false);
    const [error, setError] = createSignal('');
    const run = async (action: () => Promise<void>) => {
        if (busy()) return;
        setBusy(true);
        setError('');
        try {
            await action();
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : String(reason));
        } finally {
            setBusy(false);
        }
    };
    const change = (patch: Partial<GroupSettings>) => {
        void props.old.change(patch).catch((reason: unknown) => {
            setError(reason instanceof Error ? reason.message : String(reason));
        });
    };
    const button = (
        action: 'create' | 'delete' | 'scenario' | 'restore' | 'crop' | 'back',
        id: string,
        label: string,
        icon: string,
        disabled = false,
    ) => (
        <button
            type="button"
            id={id}
            class={`heightFitContent margin0 menu_button fa-solid fa-fw ${icon}`}
            title={t(label)}
            aria-label={t(label)}
            disabled={busy() || disabled}
            onClick={() => void run(() => props.old.action(action))}
        />
    );
    return (
        <Show when={props.state.view()}>
            {(view) => (
                <>
                    <input
                        id="rm_group_chat_name"
                        class="text_pole wide100p"
                        type="text"
                        aria-label={t('Group name')}
                        placeholder={t('Chat Name (Optional)')}
                        value={view().name}
                        onInput={(event) => change({ name: event.currentTarget.value })}
                    />
                    {props.tags()}
                    <GroupConnections
                        view={view}
                        worlds={props.worlds}
                        old={props.old}
                        busy={busy}
                        run={(action) => {
                            void run(action);
                        }}
                    />
                    <div
                        id="rm_group_top_bar"
                        class="flex-container alignitemscenter spaceBetween width100p fontsize80p"
                    >
                        <label
                            class="add_avatar avatar flex-container justifyCenter"
                            for="group_avatar_button"
                            title={t('Click to select a new avatar for this group')}
                        >
                            <div id="group_avatar_preview">
                                <div
                                    class={
                                        view().avatar.custom
                                            ? 'avatar'
                                            : `avatar avatar_collage collage_${view().avatar.images.length}`
                                    }
                                >
                                    <For each={view().avatar.images}>
                                        {(image, index) => (
                                            <img src={image} alt={t('Group avatar')} class={`img_${index() + 1}`} />
                                        )}
                                    </For>
                                </div>
                            </div>
                            <input
                                hidden
                                type="file"
                                id="group_avatar_button"
                                accept="image/*"
                                disabled={busy()}
                                aria-label={t('Upload group avatar')}
                                onChange={(event) => {
                                    const file = event.currentTarget.files?.[0];
                                    event.currentTarget.value = '';
                                    if (file) void run(() => props.old.upload(file));
                                }}
                            />
                        </label>
                        <div id="rm_group_buttons" class="flex-container paddingLeftRight5 flex2">
                            <div class="flex1 flexGap5">
                                <label id="rm_group_activation_strategy-label">{t('Group reply strategy')}</label>
                                <Select
                                    id="rm_group_activation_strategy"
                                    labelledBy="rm_group_activation_strategy-label"
                                    class="text_pole"
                                    label={t('Group reply strategy')}
                                    value={String(view().activation_strategy)}
                                    options={[
                                        [2, 'Manual'],
                                        [0, 'Natural order'],
                                        [1, 'List order'],
                                        [3, 'Pooled order'],
                                    ].map(([value, label]) => ({ value: String(value), label: t(String(label)) }))}
                                    onChange={(value) => {
                                        change({ activation_strategy: Number(value) });
                                    }}
                                />
                            </div>
                            <div class="flex1 flexGap5">
                                <label id="rm_group_generation_mode-label">{t('Group generation handling mode')}</label>
                                <Select
                                    id="rm_group_generation_mode"
                                    labelledBy="rm_group_generation_mode-label"
                                    class="text_pole"
                                    label={t('Group generation handling mode')}
                                    value={String(view().generation_mode)}
                                    options={[
                                        'Swap character cards',
                                        'Join character cards (exclude muted)',
                                        'Join character cards (include muted)',
                                    ].map((label, value) => ({ value: String(value), label: t(label) }))}
                                    onChange={(value) => {
                                        change({ generation_mode: Number(value) });
                                    }}
                                />
                            </div>
                            <Show when={view().generation_mode !== 0}>
                                <For each={['generation_mode_join_prefix', 'generation_mode_join_suffix'] as const}>
                                    {(field) => (
                                        <label class="flex1 flexGap5">
                                            {t(field.endsWith('prefix') ? 'Join Prefix' : 'Join Suffix')}
                                            <textarea
                                                id={`rm_group_${field}`}
                                                data-text-box="literal"
                                                ref={elementSetup((element) => props.old.text(element))}
                                                class="text_pole wide100p textarea_compact"
                                                rows={2}
                                                value={view()[field]}
                                                onInput={(event) => change({ [field]: event.currentTarget.value })}
                                            />
                                        </label>
                                    )}
                                </For>
                            </Show>
                        </div>
                        <div id="GroupFavDelOkBack" class="flex-container flexGap5 spaceEvenly flex1">
                            {button('back', 'rm_button_back_from_group', 'Back', 'fa-left-long')}
                            <Show when={view().id}>
                                {button(
                                    'scenario',
                                    'rm_group_scenario',
                                    'Set group chat character settings overrides',
                                    'fa-scroll',
                                )}
                            </Show>
                            <button
                                type="button"
                                id="group_favorite_button"
                                class={[
                                    'heightFitContent margin0 menu_button fa-solid fa-fw fa-star',
                                    view().fav ? 'fav_on' : 'fav_off',
                                ]}
                                aria-label={t('Favorite group')}
                                aria-pressed={view().fav ? 'true' : 'false'}
                                onClick={() => change({ fav: !view().fav })}
                            />
                            <Show when={view().id === null}>
                                {button('create', 'rm_group_submit', 'Create', 'fa-check', view().members === 0)}
                            </Show>
                            <Show when={view().customAvatar}>
                                {button('crop', 'rm_group_crop_avatar', 'Adjust crop', 'fa-crop-simple')}
                                {button('restore', 'rm_group_restore_avatar', 'Restore collage avatar', 'fa-images')}
                            </Show>
                            <Show when={view().id}>
                                {button('delete', 'rm_group_delete', 'Delete', 'fa-trash-can danger-button')}
                            </Show>
                            <div class="flex1">
                                <Show when={view().activation_strategy === 0}>
                                    <label class="checkbox_label whitespacenowrap">
                                        <input
                                            id="rm_group_allow_self_responses"
                                            type="checkbox"
                                            checked={view().allow_self_responses}
                                            onChange={(event) =>
                                                change({ allow_self_responses: event.currentTarget.checked })
                                            }
                                        />
                                        {t('Allow self responses')}
                                    </label>
                                </Show>
                                <Show when={view().id}>
                                    <label id="rm_group_automode_label" class="checkbox_label whitespacenowrap">
                                        <input
                                            id="rm_group_automode"
                                            type="checkbox"
                                            checked={view().auto}
                                            onChange={(event) => props.old.auto(event.currentTarget.checked)}
                                        />
                                        {t('Auto Mode')}
                                    </label>
                                </Show>
                                <input
                                    id="rm_group_automode_delay"
                                    class="text_pole textarea_compact widthUnset"
                                    type="number"
                                    min="1"
                                    max="999"
                                    step="1"
                                    aria-label={t('Auto Mode delay')}
                                    value={view().auto_mode_delay}
                                    onInput={(event) => {
                                        const value = event.currentTarget.valueAsNumber;
                                        if (event.currentTarget.validity.valid && Number.isFinite(value))
                                            change({ auto_mode_delay: value });
                                    }}
                                />
                            </div>
                        </div>
                    </div>
                    <Show when={error()}>{(message) => <p role="alert">{message()}</p>}</Show>
                </>
            )}
        </Show>
    );
}

export function MissingMembers(props: {
    state: ReturnType<typeof createGroupEditor>;
    old: GroupEditorPorts;
    popout?: boolean;
}) {
    return (
        <For each={props.state.view() === null ? [] : [props.state.view()!.session]}>
            {() => <MissingReport {...props} />}
        </For>
    );
}

function MissingReport(props: {
    state: ReturnType<typeof createGroupEditor>;
    old: GroupEditorPorts;
    popout?: boolean;
}) {
    const { t } = useUi();
    const [pending, setPending] = createSignal<string[]>([]);
    const [error, setError] = createSignal('');
    return (
        <Show when={props.state.view()?.missing.length}>
            <div
                id={props.popout === true ? undefined : 'rm_group_missing_members'}
                class="flex-container flexFlowColumn"
            >
                <small>{t('Not found as characters, kept in the group:')}</small>
                <For each={props.state.view()?.missing}>
                    {(avatar) => (
                        <div class="flex-container alignItemsCenter missing_group_member">
                            <span class="flex1">{avatar}</span>
                            <button
                                type="button"
                                class="menu_button"
                                disabled={pending().includes(avatar)}
                                onClick={() => {
                                    void (async () => {
                                        const id = props.state.view()?.id;
                                        if (id === null || id === undefined) return;
                                        setPending((current) => [...current, avatar]);
                                        setError('');
                                        try {
                                            await props.old.removeMissing(id, avatar);
                                        } catch (reason) {
                                            setError(reason instanceof Error ? reason.message : String(reason));
                                        } finally {
                                            setPending((current) => current.filter((item) => item !== avatar));
                                        }
                                    })();
                                }}
                            >
                                {t('Remove from group')}
                            </button>
                        </div>
                    )}
                </For>
                <Show when={error()}>{(message) => <p role="alert">{message()}</p>}</Show>
            </div>
        </Show>
    );
}
