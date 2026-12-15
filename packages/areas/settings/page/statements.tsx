import { For, Show, createSignal } from 'solid-js';
import { VIEW, isPredicate } from '../protocol.ts';
import type { Cycle, Predicate, SettingsView, Statement } from '../protocol.ts';
import { useTab, useUi } from '@st/page/context';
import { LevelName } from '@st/page/level';
import { typedValue } from './place.tsx';

// A set as read: a setting's name, a list of names, else the predicate as JSON.
export function setText(set: Predicate): string {
    if (typeof set === 'boolean') return set ? 'every setting' : 'no setting';
    if ('key' in set && set.key === 'name' && 'equals' in set) return String(set.equals);
    if ('or' in set && set.or.every((p) => typeof p === 'object' && 'key' in p && p.key === 'name' && 'equals' in p))
        return set.or.map((p) => String((p as { equals: unknown }).equals)).join(', ');
    return JSON.stringify(set);
}

// Each set of settings whose order doesn't settle, named with the statements that make it so, each at its level.
export function Cycles() {
    const { client } = useTab();
    const { t } = useUi();
    const view = client.view<SettingsView>(VIEW);
    const nameOf = (level: string) => view()?.levels.find((present) => present.level === level)?.name ?? null;
    return (
        <For each={view()?.cycles ?? []}>
            {(cycle: Cycle) => (
                <div class="settings_cycle settings_error">
                    <small>
                        <i class="fa-solid fa-rotate" /> {t('These statements don’t settle on an order for')}{' '}
                        <code class="settings_cycle_settings">{cycle.settings.join(', ')}</code>
                        {t('; read where they first repeat:')}
                    </small>
                    <ul class="settings_cycle_statements">
                        <For each={cycle.statements}>
                            {(found) => (
                                <li class="settings_cycle_statement">
                                    <LevelName level={found.level} name={nameOf(found.level)} />{' '}
                                    <small>#{found.at + 1}</small> <code>{setText(found.statement.set)}</code>{' '}
                                    <small>{found.statement.aspect}</small>{' '}
                                    <code>{JSON.stringify(found.statement.value)}</code>
                                </li>
                            )}
                        </For>
                    </ul>
                </div>
            )}
        </For>
    );
}

// The statements of the range's top level, closest-wins first: each moved up or down or taken away, and a new one
// put first. An edit names the statement as shown, and is refused when the list changed meanwhile.
export function Statements() {
    const { client } = useTab();
    const { t } = useUi();
    const view = client.view<SettingsView>(VIEW);
    const [open, setOpen] = createSignal(false);
    const [error, setError] = createSignal<string | null>(null);
    const [set, setSet] = createSignal('');
    const [aspect, setAspect] = createSignal('value');
    const [value, setValue] = createSignal('');
    const statements = () => view()?.statements ?? null;
    const answer = (result: { ok: boolean; error?: string }) => setError(result.ok ? null : (result.error ?? null));
    const move = async (from: number, to: number, saw: Statement) =>
        answer(await client.send('settings.statements.move', { from, to, saw }));
    const remove = async (at: number, saw: Statement) =>
        answer(await client.send('settings.statements.remove', { at, saw }));
    const add = async () => {
        let parsed: unknown;
        try {
            parsed = JSON.parse(set());
        } catch {
            parsed = { key: 'name', equals: set().trim() };
        }
        if (!isPredicate(parsed)) return setError(t('Not a set of settings.'));
        answer(
            await client.send('settings.statements.add', {
                statement: { set: parsed, aspect: aspect().trim(), value: typedValue(value()) },
            }),
        );
    };
    return (
        <Show when={statements() !== null}>
            <div class="settings_statements">
                <div
                    class="settings_statements_toggle flex-container alignItemsCenter"
                    onClick={() => setOpen(!open())}
                >
                    <i class={['fa-solid', open() ? 'fa-chevron-down' : 'fa-chevron-right']} />
                    <small>
                        {t('Statements at')} <LevelName level={view()?.range.to ?? 'user'} name={null} /> (
                        {statements()?.length ?? 0})
                    </small>
                </div>
                <Show when={open()}>
                    <ol class="settings_statement_list">
                        <For each={statements() ?? []}>
                            {(statement, index) => (
                                <li class="settings_statement flex-container alignItemsCenter" data-index={index()}>
                                    <code class="settings_statement_set flex1">{setText(statement.set)}</code>
                                    <small class="settings_statement_aspect">{statement.aspect}</small>
                                    <code class="settings_statement_value">{JSON.stringify(statement.value)}</code>
                                    <i
                                        class="fa-solid fa-arrow-up right_menu_button settings_statement_up"
                                        title={t('Closer')}
                                        onClick={() => index() > 0 && void move(index(), index() - 1, statement)}
                                    />
                                    <i
                                        class="fa-solid fa-arrow-down right_menu_button settings_statement_down"
                                        title={t('Farther')}
                                        onClick={() =>
                                            index() < (statements()?.length ?? 0) - 1 &&
                                            void move(index(), index() + 1, statement)
                                        }
                                    />
                                    <i
                                        class="fa-solid fa-trash-can right_menu_button settings_statement_remove"
                                        title={t('Remove')}
                                        onClick={() => void remove(index(), statement)}
                                    />
                                </li>
                            )}
                        </For>
                    </ol>
                    <div class="settings_statement_add flex-container alignItemsCenter">
                        <input
                            class="text_pole flex1 settings_statement_new_set"
                            placeholder={t('Setting name, or a set as JSON')}
                            value={set()}
                            onInput={(event) => setSet(event.currentTarget.value)}
                        />
                        <input
                            class="text_pole settings_statement_new_aspect"
                            placeholder={t('Aspect')}
                            value={aspect()}
                            onInput={(event) => setAspect(event.currentTarget.value)}
                        />
                        <input
                            class="text_pole flex1 settings_statement_new_value"
                            placeholder={t('Value (JSON, or text)')}
                            value={value()}
                            onInput={(event) => setValue(event.currentTarget.value)}
                        />
                        <div class="menu_button settings_statement_new" onClick={() => void add()}>
                            {t('Add first')}
                        </div>
                    </div>
                </Show>
                <Show when={error()}>{(text) => <small class="settings_error">{text()}</small>}</Show>
            </div>
        </Show>
    );
}
