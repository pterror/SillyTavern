import { For, Show, createEffect, createMemo, createSignal } from 'solid-js';
import { useUi } from '@st/page/context';

export type HelpArgument = {
    name: string;
    description: string;
    html: string | null;
    types: string[];
    values: string[];
    optional: boolean;
    multiple: boolean;
    defaultValue: string | null;
};
export type HelpEntry = {
    id: string;
    signature: string;
    description: string;
    html: string | null;
    category: string;
    order: number;
    aliases: { name: string; hidden: boolean }[];
    args: HelpArgument[];
    returns: string;
    examples: string[];
    rawQuotes: boolean;
    aliasOf: string | null;
};

export function matchingEntries(entries: readonly HelpEntry[], query: string) {
    const terms = [...query.replace(/[{}]/g, '').matchAll(/"([^"]*)"|(\S+)/g)];
    return entries.filter((entry) => {
        const fields = [
            entry.id,
            entry.signature,
            entry.description,
            entry.category,
            entry.returns,
            ...entry.aliases.map((alias) => alias.name),
            ...entry.args.flatMap((arg) => [arg.name, arg.description, ...arg.types, ...arg.values]),
        ].map((value) => value.toLowerCase());
        return terms.every((term) =>
            fields.some((field) => {
                if (term[1] !== undefined) return field.includes(term[1].toLowerCase());
                let after = 0;
                for (const char of (term[2] ?? '').toLowerCase()) {
                    const found = field.indexOf(char, after);
                    if (found === -1) return false;
                    after = found + 1;
                }
                return true;
            }),
        );
    });
}

export function Entries(props: { kind: 'slash' | 'macros'; rows: readonly HelpEntry[]; query?: string }) {
    const { t } = useUi();
    const [local, setLocal] = createSignal('');
    const [selected, setSelected] = createSignal<string | null>(null);
    const [alphabetic, setAlphabetic] = createSignal(false);
    const query = () => props.query ?? local();
    const rows = createMemo(() =>
        matchingEntries(props.rows, query()).toSorted((a, b) => {
            const category = a.order - b.order;
            if (category !== 0) return category;
            const label = a.category.localeCompare(b.category);
            if (label !== 0) return label;
            return alphabetic() || props.kind === 'slash' ? a.id.localeCompare(b.id) : 0;
        }),
    );
    const chosen = () => rows().find((row) => row.id === selected());
    createEffect(query, () => {
        setSelected(null);
    });
    const categories = createMemo(() => [...new Set(rows().map((row) => row.category))]);
    return (
        <div class={props.kind === 'slash' ? 'slashCommandBrowser' : 'macroBrowser'}>
            <Show when={props.query === undefined}>
                <div class="search macro-toolbar">
                    <input
                        type="search"
                        class="text_pole searchInput macro-search-input"
                        aria-label={t(props.kind === 'slash' ? 'Search slash commands' : 'Search macros')}
                        value={local()}
                        onInput={(event) => setLocal(event.currentTarget.value)}
                    />
                    <Show when={props.kind === 'macros'}>
                        <button
                            type="button"
                            class="menu_button macro-sort-btn"
                            aria-pressed={alphabetic() ? 'true' : 'false'}
                            onClick={() => setAlphabetic((value) => !value)}
                        >
                            {t('Sort A-Z')}
                        </button>
                    </Show>
                </div>
            </Show>
            <div class={props.kind === 'slash' ? 'commandContainer' : 'macro-container'}>
                <div class={props.kind === 'slash' ? 'autoComplete' : 'macro-list-panel'}>
                    <For each={categories()}>
                        {(category) => (
                            <>
                                <Show when={category !== ''}>
                                    <div class="macro-category-header">{t(category)}</div>
                                </Show>
                                <For each={rows().filter((row) => row.category === category)}>
                                    {(entry) => (
                                        <button
                                            type="button"
                                            class={[
                                                props.kind === 'slash' ? 'item' : 'macro-item',
                                                { selected: entry.id === selected(), isAlias: entry.aliasOf !== null },
                                            ]}
                                            data-macro-name={props.kind === 'macros' ? entry.id : undefined}
                                            aria-pressed={entry.id === selected() ? 'true' : 'false'}
                                            onClick={() =>
                                                setSelected((value) => (value === entry.id ? null : entry.id))
                                            }
                                        >
                                            <code class={props.kind === 'slash' ? 'name monospace' : 'macro-signature'}>
                                                {entry.signature}
                                            </code>
                                            <span class="macro-desc-preview">{entry.description}</span>
                                            <Show when={entry.aliasOf !== null}>
                                                <span
                                                    class="macro-alias-indicator fa-solid fa-arrow-turn-up"
                                                    title={`${t('Alias of')} ${entry.aliasOf}`}
                                                />
                                            </Show>
                                        </button>
                                    )}
                                </For>
                            </>
                        )}
                    </For>
                </div>
                <Show when={chosen()}>
                    {(entry) => (
                        <div class={props.kind === 'slash' ? 'autoComplete-detailsWrap' : 'macro-details-panel'}>
                            <div class={props.kind === 'slash' ? 'autoComplete-details' : 'macro-details'}>
                                <h3>
                                    <code>{entry().signature}</code>
                                </h3>
                                <Show when={entry().rawQuotes}>
                                    <p>{t('Does not alter quoted literal unnamed arguments.')}</p>
                                </Show>
                                <Show when={entry().aliasOf !== null}>
                                    <p>
                                        {t('Alias of')} <code>{entry().aliasOf}</code>
                                    </p>
                                </Show>
                                <Show
                                    when={entry().html}
                                    fallback={<p class="macro-details-text">{entry().description}</p>}
                                >
                                    {(html) => <div class="help-entry-description" innerHTML={html()} />}
                                </Show>
                                <Show when={entry().args.length > 0}>
                                    <h4>{t('Arguments')}</h4>
                                    <ul class="arguments macro-args-list">
                                        <For each={entry().args}>
                                            {(arg) => (
                                                <li class="argumentItem">
                                                    <code>{arg.name}</code>{' '}
                                                    <span class="macro-arg-type">{arg.types.join(' | ')}</span>
                                                    <Show when={arg.optional}>
                                                        <span> {t('(optional)')}</span>
                                                    </Show>
                                                    <Show when={arg.multiple}>
                                                        <span> {t('(multiple)')}</span>
                                                    </Show>
                                                    <Show when={arg.defaultValue !== null}>
                                                        <span>
                                                            {' '}
                                                            {t('Default')}: <code>{arg.defaultValue}</code>
                                                        </span>
                                                    </Show>
                                                    <Show when={arg.html} fallback={<p>{arg.description}</p>}>
                                                        {(html) => <div innerHTML={html()} />}
                                                    </Show>
                                                    <Show when={arg.values.length > 0}>
                                                        <code>{arg.values.join(' | ')}</code>
                                                    </Show>
                                                </li>
                                            )}
                                        </For>
                                    </ul>
                                </Show>
                                <h4>{t('Returns')}</h4>
                                <p class="macro-returns-content">{entry().returns}</p>
                                <Show when={entry().examples.length > 0}>
                                    <h4>{t('Example Usage')}</h4>
                                    <ul class="macro-example-list">
                                        <For each={entry().examples}>
                                            {(example) => (
                                                <li>
                                                    <code>{example}</code>
                                                </li>
                                            )}
                                        </For>
                                    </ul>
                                </Show>
                                <Show when={entry().aliases.length > 0}>
                                    <h4>{t('Aliases')}</h4>
                                    <ul class="macro-alias-list">
                                        <For each={entry().aliases}>
                                            {(alias) => (
                                                <li class={['macro-alias-item', { isHidden: alias.hidden }]}>
                                                    <code>{alias.name}</code>
                                                    <Show when={alias.hidden}>
                                                        <span class="macro-alias-hidden-badge">
                                                            {' '}
                                                            {t('(deprecated)')}
                                                        </span>
                                                    </Show>
                                                </li>
                                            )}
                                        </For>
                                    </ul>
                                </Show>
                            </div>
                        </div>
                    )}
                </Show>
            </div>
        </div>
    );
}
