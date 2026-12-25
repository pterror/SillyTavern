import { For, Show, createMemo, createSignal, flush } from 'solid-js';
import type { Anchor } from '@st/page/command-surfaces';
import type { Command } from '@st/page/commands';
import { useUi } from '@st/page/context';
import { elementId } from './controls.ts';
import type { Row } from './types.ts';

export type BulkAction = 'begin' | 'favorite' | 'tag' | 'duplicate' | 'persona' | 'delete';
// A list-specific bulk action, replacing the default `BulkAction` set; `BulkControls` translates `label`.
export type BulkItem = { id: string; label: string; icon: string };
export type ActionView = { selecting: boolean; selected: string[]; count: number; approximate: boolean; all: boolean };
export type ActionPorts = {
    mode(selecting: boolean): void;
    all(): void;
    toggle(id: string, position: number, shift: boolean): void;
    // `permanent`: Ctrl, Alt, Cmd or middle button; opens a permanent tab instead of the preview tab.
    activate(type: Row['type'], id: string, permanent?: boolean): Promise<void>;
    // A `BulkAction`, or a `BulkItem` id.
    bulk(action: string): Promise<void>;
};

export function createCharacterActions() {
    const [view, setView] = createSignal<ActionView>({
        selecting: false,
        selected: [],
        count: 0,
        approximate: false,
        all: false,
    });
    const [busy, setBusy] = createSignal(false);
    const [error, setError] = createSignal('');
    const selected = createMemo(() => new Set(view().selected));
    return {
        view,
        busy,
        error,
        selected: (id: string) => selected().has(id),
        show: (value: ActionView) => flush(() => setView(value)),
        async run(operation: () => Promise<void>) {
            if (busy()) return;
            setBusy(true);
            setError('');
            try {
                await operation();
            } catch (reason) {
                setError(reason instanceof Error ? reason.message : String(reason));
            } finally {
                setBusy(false);
            }
        },
    };
}

export type CharacterActions = ReturnType<typeof createCharacterActions>;
// Row the context menu opened on, by its character's id; `leave` undoes the selection change made by opening it.
export type MenuRow = { character: string; leave(): void };
export type RowActions = { state: CharacterActions; old: ActionPorts; menu(anchor: Anchor, row?: MenuRow): void };

const BULK_ACTIONS: readonly { id: BulkAction; label: string }[] = [
    { id: 'begin', label: 'Start with these characters' },
    { id: 'favorite', label: 'Favorite' },
    { id: 'tag', label: 'Tag' },
    { id: 'duplicate', label: 'Duplicate' },
    { id: 'persona', label: 'Put in Personas' },
    { id: 'delete', label: 'Delete' },
];

/**
 * Commands for `items`, or `BULK_ACTIONS` if absent. Lists sharing an action register the same command id;
 * `applies` tells whether this list is the current target.
 */
export function actionMenu(
    state: CharacterActions,
    old: ActionPorts,
    t: (text: string) => string,
    { items, applies = () => true }: { items?: readonly BulkItem[] | undefined; applies?: () => boolean } = {},
): Command[] {
    const listed: readonly { id: string; label: string }[] = items ?? BULK_ACTIONS;
    return listed.map(({ id, label }) => ({
        id: `characters.bulk.${id}`,
        label: t(label),
        category: t('Characters'),
        ...(id === 'delete' && !items ? { className: 'danger-button' } : {}),
        // With one, its row's own menu has it.
        when: () => applies() && !state.busy() && state.view().count > (id === 'begin' ? 1 : 0),
        run: () => {
            void state.run(() => old.bulk(id));
        },
    }));
}

export function BulkControls(
    props: RowActions & { idPrefix?: string | undefined; items?: readonly BulkItem[] | undefined },
) {
    const { t } = useUi();
    return (
        <>
            <button
                id={elementId(props.idPrefix, 'bulkEditButton')}
                type="button"
                class={['menu_button fa-solid fa-edit', { bulk_edit_overlay_active: props.state.view().selecting }]}
                aria-label={t('Select characters')}
                aria-pressed={props.state.view().selecting ? 'true' : 'false'}
                disabled={props.state.busy()}
                onClick={() => props.old.mode(!props.state.view().selecting)}
            />
            <Show when={props.state.view().selecting}>
                <span
                    id={elementId(props.idPrefix, 'bulkSelectedCount')}
                    class="paginationjs-nav"
                    aria-live="polite"
                    aria-label={`${props.state.view().approximate ? '~' : ''}${props.state.view().count} ${t('characters selected')}`}
                >
                    {props.state.view().approximate ? '~' : ''}
                    {props.state.view().count}
                </span>
                <button
                    id={elementId(props.idPrefix, 'bulkSelectAllButton')}
                    type="button"
                    class="menu_button fa-solid fa-check-double"
                    aria-label={t('Select all characters')}
                    aria-pressed={props.state.view().all ? 'true' : 'false'}
                    disabled={props.state.busy()}
                    onClick={() => props.old.all()}
                />
                <Show
                    when={props.items}
                    fallback={
                        <>
                            <button
                                type="button"
                                class="menu_button"
                                aria-label={t('Actions for selected characters')}
                                disabled={props.state.busy() || props.state.view().count === 0}
                                onClick={(event) => props.menu(event.currentTarget)}
                            >
                                {t('Actions')}
                            </button>
                            <button
                                id={elementId(props.idPrefix, 'bulkDeleteButton')}
                                type="button"
                                class="menu_button fa-solid fa-trash danger-button"
                                aria-label={t('Delete selected characters')}
                                disabled={props.state.busy() || props.state.view().count === 0}
                                onClick={() => {
                                    void props.state.run(() => props.old.bulk('delete'));
                                }}
                            />
                        </>
                    }
                >
                    {(items) => (
                        <For each={items()}>
                            {(item) => (
                                <button
                                    id={elementId(props.idPrefix, `bulk-${item.id}`)}
                                    type="button"
                                    class="menu_button menu_button_icon"
                                    disabled={props.state.busy() || props.state.view().count === 0}
                                    onClick={() => {
                                        void props.state.run(() => props.old.bulk(item.id));
                                    }}
                                >
                                    <i class={`fa-solid ${item.icon}`} aria-hidden="true" />
                                    {t(item.label)}
                                </button>
                            )}
                        </For>
                    )}
                </Show>
            </Show>
            <Show when={props.state.error()}>{(error) => <p role="alert">{error()}</p>}</Show>
        </>
    );
}
