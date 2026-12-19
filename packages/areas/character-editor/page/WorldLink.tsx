import { For, Show, createSignal } from 'solid-js';
import { useTab, useUi } from '@st/page/context';
import { CARD_VIEW } from '../protocol.ts';
import type { CardView } from '../protocol.ts';
import type { CardActions } from './ports.ts';

export type WorldActions = Pick<
    CardActions,
    'worldNames' | 'extraBooks' | 'linkWorld' | 'linkExtraBooks' | 'openWorld' | 'openBook'
>;

// The worlds the character links: its own (the card's `extensions.world`) and the extra books besides it.
export function WorldLink(props: { avatar: string; actions: WorldActions }) {
    const { t } = useUi();
    const card = useTab().client.view<CardView>(CARD_VIEW);
    const world = () => card()?.card?.world ?? null;
    // Read when the section opens and after each change: the old page holds both lists.
    const [names, setNames] = createSignal<string[]>([]);
    const [extras, setExtras] = createSignal<string[]>([]);
    const read = () => {
        setNames(props.actions.worldNames());
        setExtras(props.actions.extraBooks(props.avatar));
    };
    const options = () => {
        const linked = world();
        return linked === null || names().includes(linked) ? names() : [linked, ...names()];
    };
    return (
        <details class="character-editor-world-link" onToggle={read}>
            <summary>
                {t('World')}: {world() ?? t('None')}
                <Show when={world() !== null && names().length > 0 && !names().includes(world()!)}>
                    {' '}
                    <span class="character-editor-world-missing">{t('(missing)')}</span>
                </Show>
            </summary>
            <div class="character-editor-world-body">
                <label>
                    {t('Primary Lorebook')}
                    <select
                        class="text_pole character-editor-world-primary"
                        value={world() ?? ''}
                        onFocus={read}
                        onChange={(event) => {
                            const name = event.currentTarget.value;
                            void props.actions.linkWorld(props.avatar, name === '' ? null : name);
                        }}
                    >
                        <option value="">{t('None')}</option>
                        <For each={options()}>{(name) => <option value={name}>{name}</option>}</For>
                    </select>
                </label>
                <label>
                    {t('Additional Lorebooks')}
                    <select
                        class="text_pole character-editor-world-extra"
                        multiple
                        size={Math.min(6, Math.max(2, names().length))}
                        onFocus={read}
                        onChange={(event) => {
                            const books = [...event.currentTarget.selectedOptions].map((each) => each.value);
                            void props.actions.linkExtraBooks(props.avatar, books).then(read);
                        }}
                    >
                        <For each={names().filter((name) => name !== world())}>
                            {(name) => (
                                <option value={name} selected={extras().includes(name)}>
                                    {name}
                                </option>
                            )}
                        </For>
                    </select>
                </label>
                <Show when={card()?.card?.book}>
                    <button
                        type="button"
                        class="menu_button character-editor-book"
                        onClick={() => void props.actions.openBook(props.avatar)}
                    >
                        {t('View / Edit Embedded Lore')}
                    </button>
                </Show>
            </div>
        </details>
    );
}
