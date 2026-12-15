import { For, Show, createContext, createSignal, useContext } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { FIELDS, PLACES, VIEW, isPresetLevel, samplerSelectOf } from '../protocol.ts';
import type { Field, Predicate, SettingsView, Statement } from '../protocol.ts';
import { GROUPS } from '../settings-data.js';
import { useUi } from '@st/page/context';
import {
    Checkbox,
    FieldBlock,
    JsonArea,
    NumberBox,
    Radio,
    Select,
    Slider,
    TextArea,
    UnsetButton,
    isVisible,
} from './fields.tsx';
import type { FieldState } from './fields.tsx';

// How a panel draws its fields: the settings panels' chat completion, text generation and shared styles, and the
// World Info activation rows.
export type Variant = 'cc' | 'tg' | 'common' | 'wi';

// What a panel adds to a field of its place, by the setting's name: chrome after it, or a reason it can't be edited.
export type Extras = Record<string, { after?: () => JSX.Element; disabled?: () => boolean }>;

const byName = new Map(FIELDS.map((field) => [field.setting, field]));

const nameIs = (name: string): Predicate => ({ key: 'name', equals: name });

// The selection a panel's select mode makes: the place's predicate itself when all it shows are selected, so it covers
// the settings a later version adds, else the settings picked by name.
type Selection = {
    active: () => boolean;
    picked: (name: string) => boolean;
    pick: (name: string, on: boolean) => void;
};
const SelectionContext = createContext<Selection>({ active: () => false, picked: () => false, pick: () => {} });

function useSource() {
    const { client } = useUi();
    const view = client.view<SettingsView>(VIEW);
    return () => view()?.api.source ?? '';
}

function Info(props: { tip: string; i18n?: string | undefined }) {
    const { t } = useUi();
    return <span class="fa-solid fa-circle-info opacity50p margin5" title={t(props.tip, props.i18n)} />;
}

function Pick(props: { field: Field }) {
    const selection = useContext(SelectionContext);
    const { t } = useUi();
    return (
        <Show when={selection.active()}>
            <input
                type="checkbox"
                class="settings_pick"
                data-pick={props.field.setting}
                aria-label={`${t('Select')}: ${t(props.field.label, props.field.i18n)}`}
                checked={selection.picked(props.field.setting) === true}
                onChange={(event) => selection.pick(props.field.setting, event.currentTarget.checked)}
            />
        </Show>
    );
}

function Hints(props: { field: Field }) {
    const { t } = useUi();
    const source = useSource();
    const shown = () =>
        (props.field.hints ?? []).filter((hint) => {
            if (hint.sources === undefined) return true;
            const listed = hint.sources.includes(source());
            return hint.except === true ? !listed : listed;
        });
    return (
        <Show when={props.field.description !== undefined || shown().length > 0}>
            <div class="toggle-description justifyLeft">
                <Show when={props.field.description}>
                    {(text) => <span>{t(text(), props.field.descriptionI18n)} </span>}
                </Show>
                <For each={shown()}>{(hint) => <strong>{t(hint.text, hint.i18n)} </strong>}</For>
            </div>
        </Show>
    );
}

function Title(props: { state: FieldState; class?: string | undefined }) {
    const { t } = useUi();
    const field = () => props.state.field;
    return (
        <div class={props.class ?? 'range-block-title'}>
            <Pick field={field()} />
            <span>{t(field().label, field().i18n)}</span>
            <Show when={field().tip}>{(tip) => <Info tip={tip()} i18n={field().tipI18n} />}</Show>
            <Show when={field().link}>
                {(link) => <a href={link()} target="_blank" class="opacity50p fa-solid fa-circle-question" />}
            </Show>
            <Show when={field().maximize}>
                <i
                    class="editor_maximize fa-solid fa-maximize right_menu_button"
                    data-for={field().id}
                    title={t('Expand the editor')}
                />
            </Show>
            <UnsetButton field={props.state} />
            <Show when={field().restore}>
                {(id) => (
                    <div
                        id={id()}
                        title={t('Restore default')}
                        class="right_menu_button"
                        onClick={() => props.state.reset()}
                    >
                        <div class="fa-solid fa-clock-rotate-left" />
                    </div>
                )}
            </Show>
        </div>
    );
}

function ChoiceField(props: { state: FieldState }) {
    const { t } = useUi();
    const field = () => props.state.field;
    const chosen = () => {
        const option = field().options?.find((o) => o.value === props.state.value());
        return option ? t(option.label, option.i18n) : '';
    };
    return (
        <div class="inline-drawer wide100p flexFlowColumn">
            <div class="inline-drawer-toggle inline-drawer-header">
                <div class="flex-container alignItemsCenter">
                    <Pick field={field()} />
                    <b>{t(field().label, field().i18n)}</b>
                    <Show when={field().tip}>
                        {(tip) => <span title={t(tip(), field().tipI18n)} class="opacity50p fa-solid fa-circle-info" />}
                    </Show>
                    <small class="flexBasis100p">
                        (<span id={field().display}>{chosen()}</span>)
                    </small>
                    <UnsetButton field={props.state} />
                </div>
                <div class="fa-solid fa-circle-chevron-down inline-drawer-icon down" />
            </div>
            <div class="inline-drawer-content">
                <For each={field().options ?? []}>
                    {(option, index) => (
                        <label class="checkbox_label flexWrap alignItemsCenter" for={field().inputs?.[index()]}>
                            <Radio field={props.state} index={index()} name={field().inputName ?? field().id} />
                            <span>{t(option.label, option.i18n)}</span>
                            <Show when={option.description}>
                                {(text) => <small class="flexBasis100p">{t(text(), option.descriptionI18n)}</small>}
                            </Show>
                        </label>
                    )}
                </For>
            </div>
        </div>
    );
}

function Control(props: { state: FieldState; variant: Variant; disabled?: boolean | undefined }) {
    const { t } = useUi();
    const field = () => props.state.field;
    const placeholder = () => {
        const text = field().placeholder;
        return text === undefined ? undefined : t(text, field().placeholderI18n);
    };
    switch (field().kind) {
        case 'range':
            return (
                <Slider
                    field={props.state}
                    counterId={field().counter ?? `${field().id}_counter`}
                    variant={props.variant === 'tg' ? 'neo' : props.variant === 'common' ? 'neo-wide' : 'block'}
                />
            );
        case 'number':
            return (
                <NumberBox
                    field={props.state}
                    class={
                        props.variant === 'wi'
                            ? 'text_pole wi-settings-number'
                            : props.variant === 'tg'
                              ? 'text_pole textAlignCenter'
                              : 'text_pole'
                    }
                />
            );
        case 'checkbox':
            return <Checkbox field={props.state} />;
        case 'select':
            return (
                <Select
                    field={props.state}
                    class={props.variant === 'wi' ? 'text_pole wi-settings-select' : 'text_pole'}
                    keys={Object.fromEntries(
                        (field().options ?? []).flatMap((o) =>
                            o.i18n === undefined ? [] : [[String(o.value), o.i18n]],
                        ),
                    )}
                    disabled={props.disabled === true}
                />
            );
        case 'json':
            return <JsonArea field={props.state} placeholder={placeholder()} />;
        case 'text':
            return (
                <TextArea
                    field={props.state}
                    class={
                        field().monospace === true
                            ? 'text_pole textarea_compact monospace'
                            : 'text_pole textarea_compact autoSetHeight'
                    }
                    rows={field().rows}
                    name={field().inputName}
                    placeholder={placeholder()}
                />
            );
        case 'choice':
            return <ChoiceField state={props.state} />;
    }
}

const COMMON_BLOCK =
    'range-block-range-and-counter alignitemscenter flex-container marginBot5 flexFlowColumn flexBasis48p flexGrow flexShrink gap0';

function blockClass(field: Field, variant: Variant): string {
    if (variant === 'wi') return 'wi-settings-row';
    if (field.kind === 'checkbox') {
        if (variant === 'cc') return 'range-block';
        if (variant === 'common') return 'flex-container alignitemscenter justifyCenter marginTop5';
        return 'checkbox_label flexGrow flexShrink';
    }
    if (variant === 'common') return 'flex-container flexFlowColumn alignitemscenter wide100p gap0';
    if (variant === 'tg' && (field.kind === 'range' || field.kind === 'number'))
        return 'alignitemscenter flex-container flexFlowColumn flexBasis30p flexGrow flexShrink gap0';
    if (field.kind === 'text' || field.kind === 'json')
        return variant === 'cc' ? 'range-block m-t-1' : 'range-block wide100p';
    return 'range-block';
}

function FieldView(props: { field: Field; variant: Variant; extras?: Extras | undefined }) {
    const { t } = useUi();
    const extra = () => props.extras?.[props.field.setting];
    return (
        <FieldBlock id={props.field.id} blockId={props.field.block} class={blockClass(props.field, props.variant)}>
            {(state) => (
                <Show
                    when={props.variant !== 'wi'}
                    fallback={
                        <label class="wi-settings-label" for={props.field.id} title={t(props.field.tip ?? '')}>
                            <Pick field={props.field} />
                            <span class="wi-settings-control">
                                <Control state={state} variant="wi" />
                            </span>
                            <span class="wi-settings-name">{t(props.field.label, props.field.i18n)}</span>
                        </label>
                    }
                >
                    <Show
                        when={props.field.kind === 'checkbox'}
                        fallback={
                            <>
                                <Show when={props.field.kind !== 'choice'}>
                                    <Title state={state} class={props.variant === 'cc' ? undefined : ''} />
                                </Show>
                                <Control state={state} variant={props.variant} disabled={extra()?.disabled?.()} />
                            </>
                        }
                    >
                        <label class="checkbox_label widthFreeExpand flexWrap" for={props.field.id}>
                            <Pick field={props.field} />
                            <Checkbox field={state} />
                            <span
                                title={
                                    props.field.tip === undefined ? undefined : t(props.field.tip, props.field.tipI18n)
                                }
                            >
                                {t(props.field.label, props.field.i18n)}
                            </span>
                            <Show when={extra()?.after}>{(after) => after()()}</Show>
                            <UnsetButton field={state} />
                        </label>
                    </Show>
                    <Hints field={props.field} />
                    <Show when={props.field.kind !== 'checkbox' && extra()?.after}>{(after) => after()()}</Show>
                </Show>
            )}
        </FieldBlock>
    );
}

// The group chain of a field, broadest first.
function groupsOf(field: Field): string[] {
    const chain: string[] = [];
    let group = field.group;
    while (group !== undefined && !chain.includes(group)) {
        chain.unshift(group);
        group = (GROUPS[group] as { parent?: string } | undefined)?.parent;
    }
    return chain;
}

type Node = { field: Field } | { group: string; children: Node[] };

// The fields as drawn: consecutive fields of a group in one node, its subgroups inside it.
function nodesOf(fields: readonly Field[], depth = 0): Node[] {
    const nodes: Node[] = [];
    let i = 0;
    while (i < fields.length) {
        const group = groupsOf(fields[i]!)[depth];
        if (group === undefined) {
            nodes.push({ field: fields[i]! });
            i++;
            continue;
        }
        let j = i;
        while (j < fields.length && groupsOf(fields[j]!)[depth] === group) j++;
        nodes.push({ group, children: nodesOf(fields.slice(i, j), depth + 1) });
        i = j;
    }
    return nodes;
}

const fieldsIn = (node: Node): Field[] => ('field' in node ? [node.field] : node.children.flatMap(fieldsIn));

function GroupView(props: { group: string; children: Node[]; variant: Variant; extras?: Extras | undefined }) {
    const { t } = useUi();
    const data = () => GROUPS[props.group] ?? {};
    const visibleField = useVisibility();
    const visible = () => fieldsIn({ group: props.group, children: props.children }).some(visibleField);
    const content = () => <Nodes nodes={props.children} variant={props.variant} extras={props.extras} />;
    const header = () => (
        <Show when={data().label}>
            {(label) => (
                <h4 class="wide100p textAlignCenter">
                    <span>{t(label(), data().i18n)}</span>
                    <Show when={data().tip}>{(tip) => <Info tip={tip()} i18n={data().tipI18n} />}</Show>
                    <Show when={data().link}>
                        {(link) => (
                            <a href={link()} target="_blank">
                                <span class="fa-solid fa-up-right-from-square note-link-span" />
                            </a>
                        )}
                    </Show>
                </h4>
            )}
        </Show>
    );
    return (
        <Show when={visible()}>
            <Show
                when={data().drawer === true}
                fallback={
                    <Show
                        when={props.variant === 'wi'}
                        fallback={
                            <Show
                                when={props.variant === 'common'}
                                fallback={
                                    <div id={props.group} class="wide100p settings_group">
                                        {header()}
                                        <div class="flex-container flexFlowRow gap10px flexShrink justifyCenter wide100p">
                                            {content()}
                                        </div>
                                    </div>
                                }
                            >
                                <div id={props.group} class={COMMON_BLOCK}>
                                    {content()}
                                </div>
                            </Show>
                        }
                    >
                        <section id={props.group} class="wi-settings-section">
                            {content()}
                        </section>
                    </Show>
                }
            >
                <div id={props.group} class="inline-drawer wide100p">
                    <div class="inline-drawer-toggle inline-drawer-header">
                        <b>{t(data().label ?? '', data().i18n)}</b>
                        <div class="fa-solid fa-circle-chevron-down inline-drawer-icon down" />
                    </div>
                    <div class="inline-drawer-content wide100p">{content()}</div>
                </div>
            </Show>
        </Show>
    );
}

function useVisibility() {
    const { client } = useUi();
    const view = client.view<SettingsView>(VIEW);
    return (field: Field) => {
        const current = view();
        return !!current && isVisible(field, current.api, samplerSelectOf(current));
    };
}

function Nodes(props: { nodes: Node[]; variant: Variant; extras?: Extras | undefined }) {
    return (
        <For each={props.nodes}>
            {(node) =>
                'field' in node ? (
                    <FieldView field={node.field} variant={props.variant} extras={props.extras} />
                ) : (
                    <GroupView
                        group={node.group}
                        children={node.children}
                        variant={props.variant}
                        extras={props.extras}
                    />
                )
            }
        </For>
    );
}

// A value typed for a statement: JSON, else the text itself.
export function typedValue(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
}

function SelectBar(props: {
    place: string;
    all: () => boolean;
    onAll: (on: boolean) => void;
    set: () => Predicate | null;
}) {
    const { client, t } = useUi();
    const view = client.view<SettingsView>(VIEW);
    const [error, setError] = createSignal<string | null>(null);
    const [value, setValue] = createSignal('');
    const [level, setLevel] = createSignal('');
    const [on, setOn] = createSignal(true);
    const [metaKey, setMetaKey] = createSignal('');
    const [metaValue, setMetaValue] = createSignal('');
    const switchable = () =>
        (view()?.levels ?? []).filter((present) => present.level !== 'default' && present.level !== 'group');
    const send = async (statement: Omit<Statement, 'set'>) => {
        const set = props.set();
        if (set === null) return;
        setError(null);
        const result = await client.send('settings.statements.add', { statement: { set, ...statement } });
        if (!result.ok) setError(result.error);
    };
    return (
        <div class="settings_select_bar flex-container flexFlowColumn wide100p" data-place={props.place}>
            <div class="flex-container alignItemsCenter">
                <label class="checkbox_label">
                    <input
                        type="checkbox"
                        class="settings_pick_all"
                        checked={props.all()}
                        onChange={(event) => props.onAll(event.currentTarget.checked)}
                    />
                    <small>{t('Select all shown')}</small>
                </label>
                <small class="opacity50p">
                    {props.set() === null ? t('Nothing selected') : t('Statements go to the top of the range')}
                </small>
            </div>
            <Show when={props.set() !== null}>
                <div class="flex-container alignItemsCenter">
                    <input
                        class="text_pole flex1 settings_state_value"
                        placeholder={t('Value (JSON, or text)')}
                        value={value()}
                        onInput={(event) => setValue(event.currentTarget.value)}
                    />
                    <div
                        class="menu_button settings_state"
                        onClick={() => void send({ aspect: 'value', value: typedValue(value()) })}
                    >
                        {t('State for selected')}
                    </div>
                </div>
                <div class="flex-container alignItemsCenter">
                    <select
                        class="text_pole flex1 settings_switch_level"
                        value={level()}
                        onChange={(event) => setLevel(event.currentTarget.value)}
                    >
                        <option value="">{t('Level…')}</option>
                        <For each={switchable()}>
                            {(present) => (
                                <option value={present.level}>
                                    {present.name ?? (isPresetLevel(present.level) ? present.level : t(present.level))}
                                </option>
                            )}
                        </For>
                    </select>
                    <select
                        class="text_pole settings_switch_on"
                        value={on() ? 'on' : 'off'}
                        onChange={(event) => setOn(event.currentTarget.value === 'on')}
                    >
                        <option value="on">{t('on')}</option>
                        <option value="off">{t('off')}</option>
                    </select>
                    <div
                        class="menu_button settings_switch"
                        onClick={() => level() !== '' && void send({ aspect: `on:${level()}`, value: on() })}
                    >
                        {t('Switch level for selected')}
                    </div>
                </div>
                <div class="flex-container alignItemsCenter">
                    <input
                        class="text_pole settings_meta_key"
                        placeholder={t('Metadata key')}
                        value={metaKey()}
                        onInput={(event) => setMetaKey(event.currentTarget.value)}
                    />
                    <input
                        class="text_pole flex1 settings_meta_value"
                        placeholder={t('Value (JSON, or text)')}
                        value={metaValue()}
                        onInput={(event) => setMetaValue(event.currentTarget.value)}
                    />
                    <div
                        class="menu_button settings_meta"
                        onClick={() =>
                            metaKey().trim() !== '' &&
                            void send({ aspect: `meta:${metaKey().trim()}`, value: typedValue(metaValue()) })
                        }
                    >
                        {t('Set metadata for selected')}
                    </div>
                </div>
            </Show>
            <Show when={error()}>{(text) => <small class="settings_error">{text()}</small>}</Show>
        </div>
    );
}

// The fields of a place: the settings its predicate covers, as the view gives them, that have a field, in
// settings-data.js's order, drawn in their groups; with a select mode making statements about the settings selected.
export function PlaceFields(props: {
    place: string;
    variant: Variant;
    extras?: Extras | undefined;
    children?: JSX.Element;
}) {
    const { client, t } = useUi();
    const view = client.view<SettingsView>(VIEW);
    const fields = () => (view()?.places[props.place] ?? []).flatMap((name) => byName.get(name) ?? []);
    const visibleField = useVisibility();
    const shown = () => fields().filter(visibleField);
    const [selecting, setSelecting] = createSignal(false);
    const [all, setAll] = createSignal(false);
    const [picked, setPicked] = createSignal<ReadonlySet<string>>(new Set<string>());
    const selectAll = (on: boolean) => {
        setAll(on);
        setPicked(on ? new Set<string>(shown().map((field) => field.setting)) : new Set<string>());
    };
    const selection: Selection = {
        active: selecting,
        picked: (name) => all() || picked().has(name),
        pick: (name, on) => {
            const next = new Set(picked());
            if (on) next.add(name);
            else next.delete(name);
            setAll(false);
            setPicked(next);
        },
    };
    const set = (): Predicate | null => {
        if (all()) return PLACES[props.place] ?? null;
        const names = [...picked()];
        if (names.length === 0) return null;
        return names.length === 1 ? nameIs(names[0]!) : { or: names.map(nameIs) };
    };
    return (
        <SelectionContext value={selection}>
            <div
                class={
                    props.variant === 'cc' || props.variant === 'wi'
                        ? 'settings_place wide100p'
                        : 'settings_place flex-container wide100p justifyCenter'
                }
                data-place={props.place}
            >
                <div class="settings_place_tools wide100p flex-container justifyRight">
                    <div
                        class={['menu_button menu_button_icon settings_select_toggle', { toggleEnabled: selecting() }]}
                        title={t('Select settings to make a statement about')}
                        onClick={() => {
                            setSelecting(!selecting());
                            setAll(false);
                            setPicked(new Set<string>());
                        }}
                    >
                        <i class="fa-solid fa-list-check" />
                    </div>
                </div>
                <Show when={selecting()}>
                    <SelectBar place={props.place} all={all} onAll={selectAll} set={set} />
                </Show>
                {props.children}
                <Nodes nodes={nodesOf(fields())} variant={props.variant} extras={props.extras} />
            </div>
        </SelectionContext>
    );
}
