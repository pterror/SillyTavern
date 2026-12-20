import { For, Show, createMemo, createSignal } from 'solid-js';
import { FIELDS, VIEW, isPredicate } from '../protocol.ts';
import { BACKENDS, SETTINGS } from '../settings-index.js';
import type { Cycle, Field, Predicate, PresetLevel, SettingsView, Statement } from '../protocol.ts';
import { useTab, useUi } from '@st/page/context';
import { LevelName } from '@st/page/level';
import { levelName } from '@st/protocol/levels';
import type { Text } from '@st/protocol/text';
import { typedValue } from './place.tsx';

// Display text: a setting name, a comma-separated list of names, or the predicate as JSON.
export function setText(set: Predicate): string {
    if (typeof set === 'boolean') return set ? 'every setting' : 'no setting';
    if ('key' in set && set.key === 'name' && 'equals' in set) return String(set.equals);
    if ('or' in set && set.or.every((p) => typeof p === 'object' && 'key' in p && p.key === 'name' && 'equals' in p))
        return set.or.map((p) => String((p as { equals: unknown }).equals)).join(', ');
    return JSON.stringify(set);
}

// Lists each non-converging set of settings with the responsible statements and their levels.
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

// Editor for statements of the range's top level, closest-wins first: move up/down, remove, or add one at the top.
// Edits send the statement as displayed (`saw`); the server rejects them if the list changed meanwhile.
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

const MODE_NAMES = { chat: 'Chat completion', text: 'Text completion' } as const;

// Tells apart fields with the same label, such as the temperatures of each mode and of NovelAI's own samplers.
function qualifier(field: Field): string | Text | undefined {
    if (field.backends?.length === 1 && field.backends[0] !== undefined) return BACKENDS[field.backends[0]];
    return field.mode === undefined ? undefined : MODE_NAMES[field.mode];
}

// Setting names of a predicate listing names, else null.
function namesOf(set: Predicate): string[] | null {
    if (typeof set === 'object' && 'key' in set && set.key === 'name' && 'equals' in set) return [String(set.equals)];
    if (typeof set === 'object' && 'or' in set) {
        const names = set.or.map(namesOf);
        return names.every((list) => list !== null) ? names.flat() : null;
    }
    return null;
}

const valueText = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));

// Editor for a preset's statements, labeled by setting label rather than key. A value edit keeps the statement's
// place: `settings.statements.add` prepends, so the edited statement is moved back.
export function PresetStatements(props: { level: PresetLevel; statements: readonly Statement[] }) {
    const { client } = useTab();
    const { t } = useUi();
    const view = client.view<SettingsView>(VIEW);
    const [error, setError] = createSignal<string | null>(null);
    const [adding, setAdding] = createSignal('');
    const [value, setValue] = createSignal('');
    const nameOf = (level: string) =>
        view()?.levels.find((present) => present.level === level)?.name ?? t(levelName(level));
    const choices = createMemo(() =>
        FIELDS.map((field) => ({
            setting: field.setting,
            label: qualifier(field) === undefined ? t(field.label) : `${t(field.label)} (${t(qualifier(field) ?? '')})`,
        })),
    );
    const listId = `preset-settings-${props.level.replace(/[^A-Za-z0-9]+/g, '-')}`;
    const send = async (type: string, payload: Record<string, unknown>) => {
        const result = await client.send(type, { ...payload, level: props.level });
        setError(result.ok ? null : result.error);
        return result.ok;
    };
    const what = (statement: Statement) => {
        const names = namesOf(statement.set);
        if (statement.set === true) return t('Every setting');
        if (statement.set === false) return t('No setting');
        // Names of settings no menu shows have no label; a statement naming only those reads as a rule.
        const labels = (names ?? []).flatMap((name) => {
            const label = SETTINGS[name]?.label;
            return label === undefined ? [] : [t(label)];
        });
        return labels.length === 0 ? t('Settings matching a rule') : labels.join(', ');
    };
    const how = (statement: Statement) => {
        const { aspect, value: stated } = statement;
        if (aspect.startsWith('on:'))
            return `${stated === true ? t('Switches on') : t('Switches off')} ${nameOf(aspect.slice('on:'.length))}`;
        if (aspect === 'order')
            return `${t('Order')}: ${Array.isArray(stated) ? stated.map((level) => nameOf(String(level))).join(', ') : ''}`;
        if (aspect.startsWith('meta:')) return `${t('Metadata')}: ${valueText(stated)}`;
        return null;
    };
    const edit = async (index: number, statement: Statement, text: string) => {
        const next = { ...statement, value: typedValue(text) };
        if (!(await send('settings.statements.add', { statement: next }))) return;
        if (index > 0) await send('settings.statements.move', { from: 0, to: index, saw: next });
    };
    const add = async () => {
        const choice = choices().find((option) => option.label === adding().trim());
        if (!choice) return setError(t('Pick a setting from the list.'));
        const statement = { set: { key: 'name', equals: choice.setting }, aspect: 'value', value: typedValue(value()) };
        if (await send('settings.statements.add', { statement })) {
            setAdding('');
            setValue('');
        }
    };
    return (
        <div class="preset_statements">
            <Show when={props.statements.length > 0} fallback={<small>{t('This preset sets nothing yet.')}</small>}>
                <ol class="preset_statement_list">
                    <For each={props.statements}>
                        {(statement, index) => (
                            <li class="preset_statement" data-index={index()}>
                                <span class="preset_statement_what" title={what(statement)}>
                                    {what(statement)}
                                </span>
                                <Show
                                    when={how(statement)}
                                    fallback={
                                        <input
                                            class="text_pole preset_statement_value"
                                            aria-label={what(statement)}
                                            value={valueText(statement.value)}
                                            onChange={(event) =>
                                                void edit(index(), statement, event.currentTarget.value)
                                            }
                                        />
                                    }
                                >
                                    {(text) => <small class="preset_statement_how">{text()}</small>}
                                </Show>
                                <i
                                    class="fa-solid fa-arrow-up right_menu_button preset_statement_up"
                                    title={t('Closer')}
                                    onClick={() =>
                                        index() > 0 &&
                                        void send('settings.statements.move', {
                                            from: index(),
                                            to: index() - 1,
                                            saw: statement,
                                        })
                                    }
                                />
                                <i
                                    class="fa-solid fa-arrow-down right_menu_button preset_statement_down"
                                    title={t('Farther')}
                                    onClick={() =>
                                        index() < props.statements.length - 1 &&
                                        void send('settings.statements.move', {
                                            from: index(),
                                            to: index() + 1,
                                            saw: statement,
                                        })
                                    }
                                />
                                <i
                                    class="fa-solid fa-trash-can right_menu_button preset_statement_remove"
                                    title={t('Remove')}
                                    onClick={() =>
                                        void send('settings.statements.remove', { at: index(), saw: statement })
                                    }
                                />
                            </li>
                        )}
                    </For>
                </ol>
            </Show>
            <div class="preset_statement_add">
                <input
                    class="text_pole preset_statement_new_setting"
                    list={listId}
                    placeholder={t('Setting')}
                    value={adding()}
                    onInput={(event) => setAdding(event.currentTarget.value)}
                />
                <datalist id={listId}>
                    <For each={choices()}>{(choice) => <option value={choice.label} />}</For>
                </datalist>
                <input
                    class="text_pole preset_statement_new_value"
                    placeholder={t('Value (JSON, or text)')}
                    value={value()}
                    onInput={(event) => setValue(event.currentTarget.value)}
                />
                <button type="button" class="menu_button preset_statement_new" onClick={() => void add()}>
                    {t('Add')}
                </button>
            </div>
            <Show when={error()}>{(text) => <small class="settings_error">{text()}</small>}</Show>
        </div>
    );
}
