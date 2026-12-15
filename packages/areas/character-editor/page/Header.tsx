import { Show, createEffect, createSignal } from 'solid-js';
import { useTab, useUi } from '@st/page/context';
import { CARD_VIEW } from '../protocol.ts';
import type { CardView } from '../protocol.ts';
import type { CardActions } from './ports.ts';

type MoreItem = { value: string; label: string; run: (avatar: string) => Promise<void> | void };

// The card's image and name, with what acts on the whole character.
export function Header(props: {
    avatar: string;
    actions: CardActions;
    totals: { total: number; permanent: number } | null;
    // The total past which the card is warned of as large, in tokens.
    warnAt: number;
    undo: () => void;
    redo: () => void;
    can: (which: 'undo' | 'redo') => boolean;
}) {
    const { t } = useUi();
    const card = useTab().client.view<CardView>(CARD_VIEW);
    const now = () => card()?.card;
    const fav = () => now()?.fav === true;
    const world = () => now()?.world ?? null;
    // The world the card links, when it exists.
    const linked = () => {
        const name = world();
        return name !== null && props.actions.worldNames().includes(name) ? name : null;
    };
    const [renaming, setRenaming] = createSignal(false);
    const tab = useTab();
    // The character's usage stats, in their page's tab.
    const stats = async () => {
        const opened = await tab.openPage('usageStats');
        const shown =
            'error' in opened
                ? opened
                : await opened.client.send('usageStats.open', { of: 'character', avatar: props.avatar });
        if ('error' in shown && typeof shown.error === 'string') props.actions.failed(shown.error);
    };
    // Changes with each change of the image, so the thumbnail is read again.
    const [shot, setShot] = createSignal(0);
    // Whether the card names a source, read again as the card changes (a replace or update gives it another).
    const [hasSource, setHasSource] = createSignal(false);
    createEffect(
        () => card()?.card,
        () => {
            void props.actions.hasSource(props.avatar).then(setHasSource);
        },
    );
    const run = (action: Promise<void>) => {
        void action.finally(() => setShot((n) => n + 1));
    };

    const more: MoreItem[] = [
        { value: 'export_png', label: 'Export as PNG', run: (a) => props.actions.exportCard(a, 'png') },
        { value: 'export_json', label: 'Export as JSON', run: (a) => props.actions.exportCard(a, 'json') },
        { value: 'duplicate', label: 'Duplicate', run: (a) => props.actions.duplicate(a) },
        { value: 'persona', label: 'Convert to Persona', run: (a) => props.actions.toPersona(a) },
        { value: 'source', label: 'Link to Source', run: (a) => props.actions.openSource(a) },
        { value: 'replace', label: 'Replace / Update', run: (a) => props.actions.replace(a) },
        { value: 'import_tags', label: 'Import Tags', run: (a) => props.actions.importTags(a) },
        { value: 'styles', label: 'Allow global styles', run: (a) => props.actions.globalStyles(a) },
        { value: 'remove_avatar', label: 'Remove the image', run: (a) => props.actions.removeAvatar(a) },
    ];

    const rename = (input: HTMLInputElement) => {
        const name = input.value.trim();
        setRenaming(false);
        if (name !== '' && name !== now()?.name) void props.actions.rename(props.avatar, name);
    };

    return (
        <header class="character-editor-header">
            <button
                type="button"
                class="character-editor-avatar-button"
                title={t('Change the image')}
                aria-label={t('Change the image')}
                onClick={() => run(props.actions.uploadAvatar(props.avatar))}
            >
                <img class="character-editor-avatar" src={(shot(), props.actions.thumbnail(props.avatar))} alt="" />
            </button>
            <div class="character-editor-title">
                <Show
                    when={renaming()}
                    fallback={
                        <h2 class="character-editor-name" title={t('Rename')} onClick={() => setRenaming(true)}>
                            {now()?.name}
                        </h2>
                    }
                >
                    <input
                        class="text_pole character-editor-rename"
                        value={now()?.name ?? ''}
                        aria-label={t('Name')}
                        ref={(input: HTMLInputElement) => queueMicrotask(() => input.select())}
                        onKeyDown={(event) => {
                            if (event.key === 'Enter') rename(event.currentTarget);
                            if (event.key === 'Escape') setRenaming(false);
                        }}
                        onBlur={(event) => rename(event.currentTarget)}
                    />
                </Show>
                <Show when={props.totals}>
                    {(totals) => (
                        <small class={['character-editor-totals', { neutral_warning: totals().total > props.warnAt }]}>
                            {t('~${0} Tokens').replace('${0}', String(totals().total))} (
                            {t('${0} Permanent').replace('${0}', String(totals().permanent))})
                            <Show when={totals().total > props.warnAt}>
                                <a
                                    class="fa-solid fa-triangle-exclamation character-editor-token-warning"
                                    href="https://docs.sillytavern.app/usage/core-concepts/characterdesign/#character-tokens"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title={t("About Token 'Limits'")}
                                    aria-label={t("About Token 'Limits'")}
                                />
                            </Show>
                        </small>
                    )}
                </Show>
            </div>
            <div class="character-editor-actions">
                <button
                    type="button"
                    class={['menu_button fa-solid fa-star character-editor-fav', { fav: fav() }]}
                    title={fav() ? t('Remove from favorites') : t('Add to favorites')}
                    aria-label={t('Favorite')}
                    aria-pressed={fav() ? 'true' : 'false'}
                    onClick={() => void props.actions.favorite(props.avatar, !fav())}
                />
                <button
                    type="button"
                    class="menu_button fa-solid fa-pencil character-editor-rename-button"
                    title={t('Rename')}
                    aria-label={t('Rename')}
                    onClick={() => setRenaming(true)}
                />
                <button
                    type="button"
                    class="menu_button fa-solid fa-palette character-editor-name-style"
                    title={t('Name style')}
                    aria-label={t('Name style')}
                    onClick={() => void props.actions.nameStyle(props.avatar)}
                />
                <button
                    type="button"
                    class="menu_button fa-solid fa-crop-simple character-editor-crop"
                    title={t('Crop the image')}
                    aria-label={t('Crop the image')}
                    onClick={() => run(props.actions.cropAvatar(props.avatar))}
                />
                <button
                    type="button"
                    class={[
                        'menu_button fa-solid fa-globe character-editor-world',
                        { world_set: linked() !== null, missing: world() !== null && linked() === null },
                    ]}
                    title={world() === null ? t('No world is linked') : t('Open the linked world')}
                    disabled={linked() === null}
                    aria-label={t('World')}
                    onClick={() => {
                        const name = linked();
                        if (name !== null) props.actions.openWorld(name);
                    }}
                />
                <button
                    type="button"
                    class="menu_button fa-solid fa-ranking-star character-editor-stats"
                    title={t('Usage stats')}
                    aria-label={t('Usage stats')}
                    onClick={() => void stats()}
                />
                <button
                    type="button"
                    class="menu_button fa-solid fa-rotate-left character-editor-undo"
                    title={t('Undo')}
                    aria-label={t('Undo')}
                    disabled={!props.can('undo')}
                    onClick={() => props.undo()}
                />
                <button
                    type="button"
                    class="menu_button fa-solid fa-rotate-right character-editor-redo"
                    title={t('Redo')}
                    aria-label={t('Redo')}
                    disabled={!props.can('redo')}
                    onClick={() => props.redo()}
                />
                <select
                    class="text_pole character-editor-more"
                    aria-label={t('More…')}
                    onChange={(event) => {
                        const chosen = more.find((each) => each.value === event.currentTarget.value);
                        event.currentTarget.value = '';
                        if (chosen) run(Promise.resolve(chosen.run(props.avatar)));
                    }}
                >
                    <option value="">{t('More…')}</option>
                    {more.map((each) => (
                        <option value={each.value} disabled={each.value === 'source' && !hasSource()}>
                            {t(each.label)}
                        </option>
                    ))}
                </select>
                <button
                    type="button"
                    class="menu_button fa-solid fa-skull danger-button character-editor-delete"
                    title={t('Delete Character')}
                    aria-label={t('Delete Character')}
                    onClick={() => void props.actions.remove(props.avatar)}
                />
            </div>
        </header>
    );
}
