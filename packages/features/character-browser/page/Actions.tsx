import { Show, createMemo, createSignal } from 'solid-js';
import type { Anchor } from '@st/page/command-surfaces';
import type { Command } from '@st/page/commands';
import { useUi } from '@st/page/context';
import { elementId } from './controls.ts';
import type { Row } from './types.ts';

export type BulkAction = 'begin' | 'favorite' | 'tag' | 'duplicate' | 'persona' | 'delete';
export type ActionView = { selecting: boolean; selected: string[]; count: number; approximate: boolean; all: boolean };
export type ActionPorts = {
    mode(selecting: boolean): void;
    all(): void;
    toggle(id: string, position: number, shift: boolean): void;
    // `permanent`: Ctrl, Alt, Cmd or middle button; opens a permanent tab instead of the preview tab.
    activate(type: Row['type'], id: string, permanent: boolean): Promise<void>;
    /** `only`: to that character alone, in place of what is selected. */
    bulk(action: BulkAction, only?: string): Promise<void>;
};

export function createCharacterActions(view: () => ActionView) {
    const [busy, setBusy] = createSignal(false);
    const [error, setError] = createSignal('');
    const selected = createMemo(() => new Set(view().selected));
    return {
        view,
        busy,
        error,
        selected: (id: string) => selected().has(id),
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
// Row the context menu opened on, by its character's id. `alone`: what the list does to what is selected, the menu
// does to this one alone. `closed` is to be called once, when the menu has closed or didn't open.
export type MenuRow = { character: string; alone: boolean; closed(): void };
export type RowActions = { state: CharacterActions; ports: ActionPorts; menu(anchor: Anchor, row?: MenuRow): void };

const BULK_ACTIONS: readonly { id: BulkAction; label: string }[] = [
    { id: 'begin', label: 'Start with these characters' },
    { id: 'favorite', label: 'Favorite' },
    { id: 'tag', label: 'Tag' },
    { id: 'duplicate', label: 'Duplicate' },
    { id: 'persona', label: 'Put in Personas' },
    { id: 'delete', label: 'Delete' },
];

/**
 * Each list registers the same command ids; `applies` tells whether this one is meant. `only`: they are done to that
 * character alone, in place of what is selected.
 */
export function actionMenu(
    { state, ports }: Pick<RowActions, 'state' | 'ports'>,
    t: (text: string) => string,
    applies: () => boolean = () => true,
    only?: string,
): Command[] {
    const count = () => (only === undefined ? state.view().count : 1);
    return BULK_ACTIONS.map(({ id, label }) => ({
        id: `characters.bulk.${id}`,
        label: t(label),
        category: t('Characters'),
        ...(id === 'delete' ? { className: 'danger-button' } : {}),
        // With one, its row's own menu has it.
        when: () => applies() && !state.busy() && count() > (id === 'begin' ? 1 : 0),
        run: () => {
            void state.run(() => ports.bulk(id, only));
        },
    }));
}

/** Starts and ends selecting. */
export function SelectToggle(props: { actions: RowActions; idPrefix: string }) {
    const { t } = useUi();
    const view = () => props.actions.state.view();
    return (
        <button
            id={elementId(props.idPrefix, 'bulkEditButton')}
            type="button"
            class={['menu_button fa-solid fa-edit', { bulk_edit_overlay_active: view().selecting }]}
            aria-label={t('Select characters')}
            aria-pressed={view().selecting ? 'true' : 'false'}
            disabled={props.actions.state.busy()}
            onClick={() => props.actions.ports.mode(!view().selecting)}
        />
    );
}

/** What is there while selecting, and why what was done last failed. */
export function BulkControls(props: { actions: RowActions; idPrefix: string }) {
    const { t } = useUi();
    const view = () => props.actions.state.view();
    const count = () => `${view().approximate ? '~' : ''}${view().count}`;
    return (
        <>
            <Show when={view().selecting}>
                <span
                    id={elementId(props.idPrefix, 'bulkSelectedCount')}
                    class="paginationjs-nav"
                    aria-live="polite"
                    aria-label={`${count()} ${t('characters selected')}`}
                >
                    {count()}
                </span>
                <button
                    id={elementId(props.idPrefix, 'bulkSelectAllButton')}
                    type="button"
                    class="menu_button fa-solid fa-check-double"
                    aria-label={t('Select all characters')}
                    aria-pressed={view().all ? 'true' : 'false'}
                    disabled={props.actions.state.busy()}
                    onClick={() => props.actions.ports.all()}
                />
                <button
                    type="button"
                    class="menu_button"
                    aria-label={t('Actions for selected characters')}
                    disabled={props.actions.state.busy() || view().count === 0}
                    onClick={(event) => props.actions.menu(event.currentTarget)}
                >
                    {t('Actions')}
                </button>
                <button
                    id={elementId(props.idPrefix, 'bulkDeleteButton')}
                    type="button"
                    class="menu_button fa-solid fa-trash danger-button"
                    aria-label={t('Delete selected characters')}
                    disabled={props.actions.state.busy() || view().count === 0}
                    onClick={() => {
                        void props.actions.state.run(() => props.actions.ports.bulk('delete'));
                    }}
                />
            </Show>
            <Show when={props.actions.state.error()}>{(error) => <p role="alert">{error()}</p>}</Show>
        </>
    );
}
