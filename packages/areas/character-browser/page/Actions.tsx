import { Show, createMemo, createSignal, flush } from 'solid-js';
import type { Anchor } from '@st/page/command-surfaces';
import type { Command } from '@st/page/commands';
import { useUi } from '@st/page/context';
import { elementId } from './controls.ts';
import type { Row } from './types.ts';

export type BulkAction = 'favorite' | 'tag' | 'duplicate' | 'persona' | 'delete';
export type ActionView = { selecting: boolean; selected: string[]; count: number; approximate: boolean; all: boolean };
export type ActionPorts = {
    mode(selecting: boolean): void;
    all(): void;
    toggle(id: string, position: number, shift: boolean): void;
    activate(type: Row['type'], id: string): Promise<void>;
    bulk(action: BulkAction): Promise<void>;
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
export type RowActions = { state: CharacterActions; old: ActionPorts; menu(anchor: Anchor): void };

export function actionMenu(state: CharacterActions, old: ActionPorts, t: (text: string) => string): Command[] {
    return (['favorite', 'tag', 'duplicate', 'persona', 'delete'] as const).map((action) => ({
        id: `characters.bulk.${action}`,
        label: t(
            { favorite: 'Favorite', tag: 'Tag', duplicate: 'Duplicate', persona: 'Persona', delete: 'Delete' }[action],
        ),
        category: t('Characters'),
        ...(action === 'delete' ? { className: 'danger-button' } : {}),
        when: () => !state.busy() && state.view().count > 0,
        run: () => {
            void state.run(() => old.bulk(action));
        },
    }));
}

export function BulkControls(props: RowActions & { idPrefix?: string | undefined }) {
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
            </Show>
            <Show when={props.state.error()}>{(error) => <p role="alert">{error()}</p>}</Show>
        </>
    );
}
