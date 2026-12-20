import { For, Show, createContext, createSignal, useContext } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { PLACES, VIEW, fieldOfSetting, isPresetLevel, pageFieldOf, samplerSelectOf } from '../protocol.ts';
import type { Field, Predicate, SettingsView, Statement } from '../protocol.ts';
import { DRAWER_GROUPS, TAGS } from '../settings-index.js';
import type { SectionTag } from '../settings-index.js';
import type { Text } from '@st/protocol/text';
import { useUi } from '@st/page/context';
import {
    Checkbox,
    FieldBlock,
    JsonArea,
    NumberBox,
    PickBox,
    Radio,
    Select,
    Slider,
    TextArea,
    UnsetButton,
    isVisible,
} from './fields.tsx';
import type { FieldState } from './fields.tsx';

// Field style: chat completion, text generation or shared settings panel, or World Info activation rows.
export type Variant = 'cc' | 'tg' | 'common' | 'wi';

// Per-setting additions by a panel: `after` renders extra controls after the field; `disabled` makes it read-only.
export type Extras = Record<string, { after?: () => JSX.Element; disabled?: () => boolean }>;

const nameIs = (name: string): Predicate => ({ key: 'name', equals: name });

// Select-mode selection. When everything shown is selected, statements use the place's predicate, so they also cover
// settings added later; otherwise they name the picked settings.
type Selection = {
    active: () => boolean;
    picked: (name: string) => boolean;
    pick: (name: string, on: boolean) => void;
};
const SelectionContext = createContext<Selection>({ active: () => false, picked: () => false, pick: () => {} });

function Pick(props: { field: Field }) {
    const selection = useContext(SelectionContext);
    const { t } = useUi();
    return (
        <Show when={selection.active()}>
            <input
                type="checkbox"
                class="settings_pick"
                data-pick={props.field.setting}
                aria-label={`${t('Select')}: ${t(props.field.label)}`}
                checked={selection.picked(props.field.setting) === true}
                onChange={(event) => selection.pick(props.field.setting, event.currentTarget.checked)}
            />
        </Show>
    );
}

function Help(props: { field: Field }) {
    const { t } = useUi();
    return (
        <Show when={props.field.help}>
            {(help) => <i class="fa-solid fa-circle-info opacity50p" title={t(help())} aria-label={t(help())} />}
        </Show>
    );
}

// The label, with the unit in parentheses.
function labelText(field: Field, t: (text: string | Text) => string): string {
    return field.unit === undefined ? t(field.label) : `${t(field.label)} (${t(field.unit)})`;
}

function Title(props: { state: FieldState; class?: string | undefined }) {
    const { t } = useUi();
    const field = () => props.state.field;
    return (
        <div class={props.class ?? 'range-block-title'}>
            <Pick field={field()} />
            <span>{labelText(field(), t)}</span>
            <Help field={field()} />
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
        return option ? t(option.label) : '';
    };
    return (
        <div class="inline-drawer wide100p flexFlowColumn">
            <div class="inline-drawer-toggle inline-drawer-header">
                <div class="flex-container alignItemsCenter">
                    <Pick field={field()} />
                    <b>{labelText(field(), t)}</b>
                    <small class="flexBasis100p">
                        (<span id={field().display}>{chosen()}</span>)
                    </small>
                    <UnsetButton field={props.state} />
                </div>
                <div class="fa-solid fa-circle-chevron-down inline-drawer-icon down" />
            </div>
            <div class="inline-drawer-content">
                <For each={props.state.offered()}>
                    {({ option, index }) => (
                        <label
                            class="checkbox_label flexWrap alignItemsCenter"
                            for={field().inputs?.[index]}
                            title={option.help === undefined ? undefined : t(option.help)}
                        >
                            <Radio field={props.state} index={index} name={field().inputName ?? field().id} />
                            <span>{t(option.label)}</span>
                        </label>
                    )}
                </For>
            </div>
        </div>
    );
}

function Control(props: { state: FieldState; variant: Variant; disabled?: boolean | undefined }) {
    const field = () => props.state.field;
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
                    disabled={props.disabled === true}
                />
            );
        case 'json':
            return <JsonArea field={props.state} />;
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
                />
            );
        case 'choice':
            return <ChoiceField state={props.state} />;
        case 'pick':
            return <PickBox field={props.state} />;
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
                        <label
                            class="wi-settings-label"
                            for={props.field.id}
                            title={props.field.help === undefined ? undefined : t(props.field.help)}
                        >
                            <Pick field={props.field} />
                            <span class="wi-settings-control">
                                <Control state={state} variant="wi" />
                            </span>
                            <span class="wi-settings-name">{labelText(props.field, t)}</span>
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
                            <span>{labelText(props.field, t)}</span>
                            <Help field={props.field} />
                            <Show when={extra()?.after}>{(after) => after()()}</Show>
                            <UnsetButton field={state} />
                        </label>
                    </Show>
                    <Show when={props.field.kind !== 'checkbox' && extra()?.after}>{(after) => after()()}</Show>
                </Show>
            )}
        </FieldBlock>
    );
}

// Group ancestry of a field, broadest first; stops at a cycle.
function groupsOf(field: Field): string[] {
    const chain: string[] = [];
    let group = field.group;
    while (group !== undefined && !chain.includes(group)) {
        chain.unshift(group);
        group = DRAWER_GROUPS[group]?.parent;
    }
    return chain;
}

type Node = { field: Field } | { group: string; children: Node[] } | { section: SectionTag; children: Node[] };

// Consecutive fields sharing a group become one node, with subgroups nested inside it.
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

// Fields without a section tag first, then a node per section tag (a field's second tag), in order of first use.
function sectionNodesOf(fields: readonly Field[]): Node[] {
    const sections = new Map<SectionTag, Node[]>();
    const loose: Node[] = [];
    for (const field of fields) {
        const section = field.tags[1] as SectionTag | undefined;
        if (section === undefined) loose.push({ field });
        else sections.set(section, [...(sections.get(section) ?? []), { field }]);
    }
    return [...loose, ...[...sections].map(([section, children]) => ({ section, children }))];
}

const fieldsIn = (node: Node): Field[] => ('field' in node ? [node.field] : node.children.flatMap(fieldsIn));

function SectionView(props: { section: SectionTag; children: Node[]; variant: Variant }) {
    const { t } = useUi();
    const visibleField = useVisibility();
    const visible = () => props.children.flatMap(fieldsIn).some(visibleField);
    return (
        <Show when={visible()}>
            <section class="settings_page_section wide100p" data-section={props.section}>
                <h4 class="wide100p">{t(TAGS[props.section])}</h4>
                <Nodes nodes={props.children} variant={props.variant} />
            </section>
        </Show>
    );
}

function GroupView(props: { group: string; children: Node[]; variant: Variant; extras?: Extras | undefined }) {
    const { t } = useUi();
    const data = () => DRAWER_GROUPS[props.group] ?? {};
    const heading = () => {
        const tag = data().heading;
        return tag === undefined ? undefined : TAGS[tag];
    };
    const visibleField = useVisibility();
    const visible = () => fieldsIn({ group: props.group, children: props.children }).some(visibleField);
    const content = () => <Nodes nodes={props.children} variant={props.variant} extras={props.extras} />;
    const header = () => (
        <Show when={heading()}>
            {(text) => (
                <h4 class="wide100p textAlignCenter">
                    <span>{t(text())}</span>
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
                        <b>{t(heading() ?? '')}</b>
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
                ) : 'section' in node ? (
                    <SectionView section={node.section} children={node.children} variant={props.variant} />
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

// Parses as JSON, falling back to the raw text.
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

// Fields of the view's `places[place]` settings that have a field, in settings-index.js order, nested in their groups.
// `page`: a generated settings page's fields (`pageFieldOf`), in sections by section tag. Select mode makes statements
// about the selected settings.
export function PlaceFields(props: {
    place: string;
    variant: Variant;
    extras?: Extras | undefined;
    page?: boolean;
    children?: JSX.Element;
}) {
    const { client, t } = useUi();
    const view = client.view<SettingsView>(VIEW);
    const fields = () =>
        (view()?.places[props.place] ?? []).flatMap(
            (name) => (props.page === true ? pageFieldOf(name) : fieldOfSetting(name)) ?? [],
        );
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
                <Nodes
                    nodes={props.page === true ? sectionNodesOf(fields()) : nodesOf(fields())}
                    variant={props.variant}
                    extras={props.extras}
                />
            </div>
        </SelectionContext>
    );
}
