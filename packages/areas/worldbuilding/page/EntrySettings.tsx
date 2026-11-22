import { For, Match, Show, Switch, createSignal, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { useUi } from '@st/page/context';
import { TRIGGERS } from '../protocol.ts';
import type { CharacterFilterView, EntrySettings } from '../protocol.ts';
import { CharacterFilterSentence, filterIsSet } from './CharacterFilter.tsx';
import type { FilterChange } from './CharacterFilter.tsx';
import { dismissOn } from './dismiss.ts';
import { count, fill } from './format.ts';
import { StatusLegend } from './Status.tsx';

// Where an entry goes, in the order the sentence offers them, with upstream's `position` for each.
export const WHERES: { position: EntrySettings['position']; label: string }[] = [
    { position: 0, label: 'Before character' },
    { position: 1, label: 'After character' },
    { position: 5, label: 'Before examples' },
    { position: 6, label: 'After examples' },
    { position: 2, label: 'Top of Author’s Note' },
    { position: 3, label: 'Bottom of Author’s Note' },
    { position: 4, label: 'At depth' },
];
const OUTLET: EntrySettings['position'] = 7;
const IN_CHAT: EntrySettings['position'] = 4;

export type Comes = 'brought up' | 'always' | 'found' | 'never';

export const comesOf = (settings: Pick<EntrySettings, 'constant' | 'disable' | 'vectorized'>): Comes =>
    settings.disable ? 'never' : settings.constant ? 'always' : settings.vectorized ? 'found' : 'brought up';

const COMES: { comes: Comes; label: string; change: Partial<EntrySettings> }[] = [
    {
        comes: 'brought up',
        label: 'Keyword',
        change: { constant: false, vectorized: false, disable: false },
    },
    { comes: 'always', label: 'Constant', change: { constant: true, vectorized: false, disable: false } },
    {
        comes: 'found',
        label: 'Vectorized',
        change: { constant: false, vectorized: true, disable: false },
    },
    { comes: 'never', label: 'Disabled', change: { disable: true } },
];

const ROLES: { value: EntrySettings['role']; label: string }[] = [
    { value: 0, label: 'System' },
    { value: 1, label: 'User' },
    { value: 2, label: 'Assistant' },
];

// Upstream's `selectiveLogic`: 0 AND ANY, 1 NOT ALL, 2 NOT ANY, 3 AND ALL.
export const LOGICS: { value: EntrySettings['selectiveLogic']; label: string }[] = [
    { value: 0, label: 'Any of' },
    { value: 3, label: 'All of' },
    { value: 2, label: 'None of' },
    { value: 1, label: 'Not all of' },
];

const TRIGGER_LABELS: Record<EntrySettings['triggers'][number], string> = {
    normal: 'Normal',
    continue: 'Continue',
    impersonate: 'Impersonate',
    swipe: 'Swipe',
    regenerate: 'Regenerate',
    quiet: 'Quiet',
};

const SOURCES = [
    { field: 'matchPersonaDescription', label: 'Persona description' },
    { field: 'matchCharacterDescription', label: 'Character description' },
    { field: 'matchCharacterPersonality', label: 'Character personality' },
    { field: 'matchCharacterDepthPrompt', label: 'Character’s note' },
    { field: 'matchScenario', label: 'Scenario' },
    { field: 'matchCreatorNotes', label: 'Creator’s notes' },
] as const;

type Source = (typeof SOURCES)[number]['field'];

export const chanceOf = (settings: Pick<EntrySettings, 'probability' | 'useProbability'>): number =>
    settings.useProbability ? settings.probability : 100;

type NumberField = 'sticky' | 'cooldown' | 'delay' | 'scanDepth' | 'groupWeight';
type TextField = 'group' | 'automationId';
type FlagField = 'excludeRecursion' | 'preventRecursion' | 'ignoreBudget' | 'groupOverride';
type ChoiceField = 'caseSensitive' | 'matchWholeWords' | 'useGroupScoring';

// A sentence of the popover past its first three: shown while its field differs from upstream's default, offered under
// "+ More" otherwise.
type Extra =
    | { kind: 'number'; field: NumberField; menuLabel: string; before: string; after: string }
    | { kind: 'text'; field: TextField; menuLabel: string; before: string; after: string }
    | { kind: 'flag'; field: FlagField; menuLabel: string; label: string; tip: string }
    | {
          kind: 'choice';
          field: ChoiceField;
          menuLabel: string;
          before: string;
          after: string;
          options: { value: boolean; label: string }[];
      }
    | { kind: 'recursionLevel'; field: 'delayUntilRecursion'; menuLabel: string }
    | { kind: 'triggers'; field: 'triggers'; menuLabel: string }
    | { kind: 'sources'; field: 'sources'; menuLabel: string };

type ExtraField = Extra['field'];

const EXTRAS: Extra[] = [
    {
        kind: 'number',
        field: 'sticky',
        menuLabel: 'Sticky',
        before: 'Sticky: ',
        after: ' replies',
    },
    {
        kind: 'number',
        field: 'cooldown',
        menuLabel: 'Cooldown',
        before: 'Cooldown: ',
        after: ' replies',
    },
    {
        kind: 'number',
        field: 'delay',
        menuLabel: 'Delay',
        before: 'Delay: ',
        after: ' messages',
    },
    {
        kind: 'text',
        field: 'group',
        menuLabel: 'Inclusion group',
        before: 'Inclusion group: ',
        after: '',
    },
    {
        kind: 'number',
        field: 'groupWeight',
        menuLabel: 'Group weight',
        before: 'Group weight: ',
        after: '',
    },
    {
        kind: 'flag',
        field: 'groupOverride',
        menuLabel: 'Prioritize',
        label: 'Prioritize',
        tip: 'Wins its inclusion group when its order is highest.',
    },
    {
        kind: 'choice',
        field: 'useGroupScoring',
        menuLabel: 'Group scoring',
        before: 'Group scoring: ',
        after: '',
        options: [
            { value: true, label: 'Most key matches' },
            { value: false, label: 'Random' },
        ],
    },
    {
        kind: 'number',
        field: 'scanDepth',
        menuLabel: 'Scan depth',
        before: 'Scan depth: ',
        after: ' messages',
    },
    {
        kind: 'choice',
        field: 'caseSensitive',
        menuLabel: 'Case-sensitive',
        before: 'Case-sensitive: ',
        after: '',
        options: [
            { value: true, label: 'Yes' },
            { value: false, label: 'No' },
        ],
    },
    {
        kind: 'choice',
        field: 'matchWholeWords',
        menuLabel: 'Match whole words',
        before: 'Match whole words: ',
        after: '',
        options: [
            { value: true, label: 'Yes' },
            { value: false, label: 'No' },
        ],
    },
    { kind: 'sources', field: 'sources', menuLabel: 'Additional matching sources' },
    { kind: 'triggers', field: 'triggers', menuLabel: 'Generation triggers' },
    {
        kind: 'flag',
        field: 'excludeRecursion',
        menuLabel: 'Non-recursable',
        label: 'Non-recursable',
        tip: 'Other entries’ text can’t activate this entry.',
    },
    {
        kind: 'flag',
        field: 'preventRecursion',
        menuLabel: 'Prevent further recursion',
        label: 'Prevent further recursion',
        tip: 'This entry’s text can’t activate other entries.',
    },
    {
        kind: 'recursionLevel',
        field: 'delayUntilRecursion',
        menuLabel: 'Delay until recursion',
    },
    {
        kind: 'flag',
        field: 'ignoreBudget',
        menuLabel: 'Ignore budget',
        label: 'Ignore budget',
        tip: 'Included even when the budget is full.',
    },
    {
        kind: 'text',
        field: 'automationId',
        menuLabel: 'Automation ID',
        before: 'Automation ID: ',
        after: '',
    },
];

const sourcesOf = (settings: EntrySettings): Source[] =>
    SOURCES.filter((source) => settings[source.field]).map((source) => source.field);

// The extra's value as its sentence shows it, or null when it is at upstream's default and so isn't shown.
const extraValue = (settings: EntrySettings, extra: Extra): string | null => {
    switch (extra.kind) {
        case 'number': {
            const value = settings[extra.field];
            if (extra.field === 'groupWeight') return value === 100 ? null : String(value);
            return value === null || (extra.field !== 'scanDepth' && value === 0) ? null : String(value);
        }
        case 'text':
            return settings[extra.field].trim() === '' ? null : settings[extra.field];
        case 'flag':
            return settings[extra.field] ? '' : null;
        case 'choice': {
            const value = settings[extra.field];
            return value === null ? null : (extra.options.find((option) => option.value === value)?.label ?? null);
        }
        case 'recursionLevel': {
            const value = settings.delayUntilRecursion;
            return value === false || value === 0 ? null : value === true ? '' : String(value);
        }
        case 'triggers':
            return settings.triggers.length === 0 ? null : settings.triggers.join(',');
        case 'sources':
            return sourcesOf(settings).length === 0 ? null : sourcesOf(settings).join(',');
    }
};

// What setting the extra to upstream's default writes: the sentence's ×.
const extraCleared = (extra: Extra): Partial<Omit<EntrySettings, 'characterFilter'>> => {
    switch (extra.kind) {
        case 'number':
            return extra.field === 'groupWeight' ? { groupWeight: 100 } : { [extra.field]: null };
        case 'text':
            return { [extra.field]: '' };
        case 'flag':
            return { [extra.field]: false };
        case 'choice':
            return { [extra.field]: null };
        case 'recursionLevel':
            return { delayUntilRecursion: false };
        case 'triggers':
            return { triggers: [] };
        case 'sources':
            return Object.fromEntries(SOURCES.map((source) => [source.field, false]));
    }
};

// The change that sets a typed extra from what was typed; an empty answer takes it away.
const typedChange = (
    extra: Extract<Extra, { kind: 'number' | 'text' }>,
    typed: string,
): Partial<EntrySettings> | null => {
    const text = typed.trim();
    if (extra.kind === 'text') return { [extra.field]: text };
    if (text === '') return extraCleared(extra);
    const n = Number(text);
    const least = extra.field === 'groupWeight' ? 1 : 0;
    if (!Number.isInteger(n) || n < least) return null;
    return { [extra.field]: n };
};

function Token(props: {
    display: string;
    value: string;
    label: string;
    wide?: boolean;
    editing?: boolean;
    onSet: (typed: string) => void;
    onCancel?: () => void;
}) {
    const [editing, setEditing] = createSignal(props.editing === true);
    return (
        <Show
            when={editing()}
            fallback={
                <button type="button" class="wb-tok" aria-label={props.label} onClick={() => setEditing(true)}>
                    {props.display}
                </button>
            }
        >
            <TokenField
                value={props.value}
                label={props.label}
                wide={props.wide === true}
                onDone={(typed) => {
                    setEditing(false);
                    if (typed === null) props.onCancel?.();
                    else props.onSet(typed);
                }}
            />
        </Show>
    );
}

function TokenField(props: { value: string; label: string; wide: boolean; onDone: (typed: string | null) => void }) {
    const { focusActions } = useUi();
    let field: HTMLInputElement | undefined;
    let finished = false;
    const finish = (typed: string | null) => {
        if (finished) return;
        finished = true;
        props.onDone(typed);
    };
    onSettled(() => {
        if (!field) return;
        const input = field;
        input.select();
        return focusActions.attach(input, { confirm: () => finish(input.value), cancel: () => finish(null) });
    });
    return (
        <input
            ref={(element) => (field = element)}
            class={['text_pole margin0 wb-tok-field', { 'wb-tok-wide': props.wide }]}
            aria-label={props.label}
            value={props.value}
            onBlur={(event) => finish(event.currentTarget.value)}
        />
    );
}

function Choices<T>(props: {
    label: string;
    items: { value: T; label: string }[];
    chosen: T;
    onPick: (value: T) => void;
    style?: JSX.CSSProperties;
}) {
    const { t } = useUi();
    return (
        <span class="list-group st-floating wb-choices" role="listbox" aria-label={props.label} style={props.style}>
            <For each={props.items}>
                {(item) => (
                    <button
                        type="button"
                        role="option"
                        class={['list-group-item wb-choice', { 'wb-on': item.value === props.chosen }]}
                        aria-selected={item.value === props.chosen ? 'true' : 'false'}
                        onClick={() => props.onPick(item.value)}
                    >
                        {t(item.label)}
                    </button>
                )}
            </For>
        </span>
    );
}

const CHARACTERS_MENU_LABEL = 'Character filter';

type Change = Partial<Omit<EntrySettings, 'characterFilter'>>;

function Remove(props: { label: string; onRemove: () => void }) {
    return (
        <button type="button" class="wb-filter-remove" aria-label={props.label} onClick={() => props.onRemove()}>
            ×
        </button>
    );
}

// Picks any number of `items`; each click is one change.
function Several<T>(props: {
    label: string;
    items: { value: T; label: string }[];
    chosen: T[];
    onToggle: (value: T, on: boolean) => void;
}) {
    const { t } = useUi();
    return (
        <span
            class="list-group st-floating wb-choices"
            role="listbox"
            aria-multiselectable="true"
            aria-label={props.label}
        >
            <For each={props.items}>
                {(item) => (
                    <button
                        type="button"
                        role="option"
                        class={['list-group-item wb-choice', { 'wb-on': props.chosen.includes(item.value) }]}
                        aria-selected={props.chosen.includes(item.value) ? 'true' : 'false'}
                        onClick={() => props.onToggle(item.value, !props.chosen.includes(item.value))}
                    >
                        {t(item.label)}
                    </button>
                )}
            </For>
        </span>
    );
}

function ExtraSentence(props: {
    extra: Extra;
    settings: EntrySettings;
    adding: boolean;
    onSet: (change: Change) => void;
    onAdded: () => void;
}) {
    const { t } = useUi();
    const [open, setOpen] = createSignal(props.adding);
    const p = () => props.settings;
    const remove = () => {
        props.onAdded();
        props.onSet(extraCleared(props.extra));
    };
    const level = () => (typeof p().delayUntilRecursion === 'number' ? String(p().delayUntilRecursion) : '');
    const RemoveIt = () => <Remove label={fill(t('Remove ${0}'), t(props.extra.menuLabel))} onRemove={remove} />;
    const kinded = <K extends Extra['kind']>(kind: K) =>
        props.extra.kind === kind ? (props.extra as Extract<Extra, { kind: K }>) : false;
    const typed = () =>
        props.extra.kind === 'number' || props.extra.kind === 'text'
            ? (props.extra as Extract<Extra, { kind: 'number' | 'text' }>)
            : false;
    return (
        <Switch>
            <Match when={typed()}>
                {(extra) => (
                    <p>
                        {t(extra().before)}
                        <Token
                            display={extraValue(p(), extra()) ?? ''}
                            value={extraValue(p(), extra()) ?? ''}
                            label={t(extra().menuLabel)}
                            wide={extra().kind === 'text'}
                            editing={props.adding}
                            onSet={(typedText) => {
                                props.onAdded();
                                const change = typedChange(extra(), typedText);
                                if (change) props.onSet(change);
                            }}
                            onCancel={() => props.onAdded()}
                        />
                        {t(extra().after)}
                    </p>
                )}
            </Match>
            <Match when={kinded('flag')}>
                {(extra) => (
                    <p>
                        <span title={t(extra().tip)}>{t(extra().label)}</span>
                        <RemoveIt />
                    </p>
                )}
            </Match>
            <Match when={kinded('choice')}>
                {(extra) => (
                    <p>
                        {t(extra().before)}
                        <button
                            type="button"
                            class="wb-tok"
                            aria-expanded={open() ? 'true' : 'false'}
                            onClick={() => setOpen(!open())}
                        >
                            {t(extraValue(p(), extra()) ?? extra().options[0]?.label ?? '')}
                        </button>
                        {t(extra().after)}
                        <RemoveIt />
                        <Show when={open()}>
                            <Choices
                                label={t(extra().menuLabel)}
                                items={extra().options}
                                chosen={p()[extra().field] ?? undefined}
                                onPick={(value) => {
                                    setOpen(false);
                                    props.onAdded();
                                    props.onSet({ [extra().field]: value });
                                }}
                            />
                        </Show>
                    </p>
                )}
            </Match>
            <Match when={kinded('recursionLevel')}>
                <p>
                    {t('Delay until recursion, level ')}
                    <Token
                        display={level() === '' ? t('any') : level()}
                        value={level()}
                        label={t('Recursion level')}
                        onSet={(typedText) => {
                            const text = typedText.trim();
                            const n = Number(text);
                            if (text === '') props.onSet({ delayUntilRecursion: true });
                            else if (Number.isInteger(n) && n >= 1) props.onSet({ delayUntilRecursion: n });
                        }}
                    />
                    <RemoveIt />
                </p>
            </Match>
            <Match when={kinded('triggers')}>
                {(extra) => (
                    <p>
                        {t('Generation triggers: ')}
                        <button
                            type="button"
                            class="wb-tok"
                            aria-expanded={open() ? 'true' : 'false'}
                            onClick={() => setOpen(!open())}
                        >
                            {p().triggers.length === 0
                                ? t('…')
                                : p()
                                      .triggers.map((one) => t(TRIGGER_LABELS[one]))
                                      .join(', ')}
                        </button>
                        <RemoveIt />
                        <Show when={open()}>
                            <Several
                                label={t(extra().menuLabel)}
                                items={TRIGGERS.map((one) => ({ value: one, label: TRIGGER_LABELS[one] }))}
                                chosen={p().triggers}
                                onToggle={(one, on) => {
                                    props.onAdded();
                                    props.onSet({
                                        triggers: on
                                            ? [...p().triggers, one]
                                            : p().triggers.filter((have) => have !== one),
                                    });
                                }}
                            />
                        </Show>
                    </p>
                )}
            </Match>
            <Match when={kinded('sources')}>
                {(extra) => (
                    <p>
                        {t('Additional matching sources: ')}
                        <button
                            type="button"
                            class="wb-tok"
                            aria-expanded={open() ? 'true' : 'false'}
                            onClick={() => setOpen(!open())}
                        >
                            {sourcesOf(p()).length === 0
                                ? t('…')
                                : SOURCES.filter((source) => p()[source.field])
                                      .map((source) => t(source.label))
                                      .join(', ')}
                        </button>
                        <RemoveIt />
                        <Show when={open()}>
                            <Several
                                label={t(extra().menuLabel)}
                                items={SOURCES.map((source) => ({ value: source.field, label: source.label }))}
                                chosen={sourcesOf(p())}
                                onToggle={(field, on) => {
                                    props.onAdded();
                                    props.onSet({ [field]: on });
                                }}
                            />
                        </Show>
                    </p>
                )}
            </Match>
        </Switch>
    );
}

export function LogicToken(props: { settings: EntrySettings; onSet: (change: Change) => void }) {
    const { t } = useUi();
    const [open, setOpen] = createSignal(false);
    return (
        <>
            <button
                type="button"
                class="wb-tok"
                aria-expanded={open() ? 'true' : 'false'}
                onClick={() => setOpen(!open())}
            >
                {t(LOGICS.find((logic) => logic.value === props.settings.selectiveLogic)?.label ?? '')}
            </button>
            <Show when={open()}>
                <Choices
                    label={t('Secondary key logic')}
                    items={LOGICS}
                    chosen={props.settings.selectiveLogic}
                    onPick={(value) => {
                        setOpen(false);
                        props.onSet({ selectiveLogic: value });
                    }}
                />
            </Show>
        </>
    );
}

export function EntrySettingsPopover(props: {
    settings: EntrySettings;
    characterFilter: CharacterFilterView;
    tokens: number | null;
    opener: () => HTMLElement | undefined;
    onSet: (fields: Change) => void;
    onFilter: (change: FilterChange) => void;
    onClose: () => void;
}) {
    const { t } = useUi();
    const [list, setList] = createSignal<'more' | null>(null);
    const [adding, setAdding] = createSignal<ExtraField | null>(null);
    const [filtering, setFiltering] = createSignal(false);
    const filterVisible = () => filterIsSet(props.characterFilter) || filtering();
    let box: HTMLDivElement | undefined;
    dismissOn(() => box, props.onClose, props.opener);
    const p = () => props.settings;
    const chance = () => chanceOf(p());
    const wheres = () => [...WHERES, { position: OUTLET, label: 'Outlet' }];
    const toggle = (which: 'more') => setList(list() === which ? null : which);
    const visibleExtras = () => EXTRAS.filter((extra) => extraValue(p(), extra) !== null || adding() === extra.field);
    const offered = () => EXTRAS.filter((extra) => extraValue(p(), extra) === null && adding() !== extra.field);
    const add = (extra: Extra) => {
        setList(null);
        if (extra.kind === 'flag') props.onSet({ [extra.field]: true });
        else if (extra.kind === 'recursionLevel') props.onSet({ delayUntilRecursion: true });
        else setAdding(extra.field);
    };
    return (
        <div class="wb-settings" role="dialog" aria-label={t('Entry settings')} ref={(element) => (box = element)}>
            <div class="wb-settings-head">
                <b>{t('Entry settings')}</b>
                <Show when={props.tokens !== null}>
                    <span>{fill(t('${0} tokens'), count(props.tokens ?? 0))}</span>
                </Show>
                <button
                    type="button"
                    class="wb-settings-close"
                    aria-label={t('Close entry settings')}
                    onClick={props.onClose}
                >
                    ×
                </button>
            </div>
            <div class="wb-settings-body">
                <StatusLegend />
                <div class="wb-settings-fields">
                    <label>
                        <span>{t('Status')}</span>
                        <select
                            class="text_pole margin0"
                            aria-label={t('Status')}
                            value={comesOf(p())}
                            onChange={(event) =>
                                props.onSet(
                                    COMES.find((item) => item.comes === event.currentTarget.value)?.change ?? {},
                                )
                            }
                        >
                            <For each={COMES}>{(item) => <option value={item.comes}>{t(item.label)}</option>}</For>
                        </select>
                    </label>
                    <label>
                        <span>{t('Probability (%)')}</span>
                        <input
                            class="text_pole margin0"
                            type="number"
                            step="any"
                            min="0"
                            max="100"
                            value={chance()}
                            onChange={(event) => {
                                const n = event.currentTarget.valueAsNumber;
                                if (Number.isFinite(n) && n >= 0 && n <= 100)
                                    props.onSet({ probability: n, useProbability: n < 100 });
                                else event.currentTarget.value = String(chance());
                            }}
                        />
                    </label>
                    <label class="wb-settings-full">
                        <span>{t('Position')}</span>
                        <select
                            class="text_pole margin0"
                            aria-label={t('Position')}
                            value={p().position}
                            onChange={(event) =>
                                props.onSet({
                                    position: Number(event.currentTarget.value) as EntrySettings['position'],
                                })
                            }
                        >
                            <For each={wheres()}>
                                {(item) => <option value={item.position}>{t(item.label)}</option>}
                            </For>
                        </select>
                    </label>
                    <Show when={p().position === OUTLET}>
                        <label class="wb-settings-full">
                            <span>{t('Outlet name')}</span>
                            <input
                                class="text_pole margin0"
                                value={p().outletName}
                                onChange={(event) => props.onSet({ outletName: event.currentTarget.value.trim() })}
                            />
                        </label>
                    </Show>
                    <Show when={p().position === IN_CHAT}>
                        <label>
                            <span>{t('Depth')}</span>
                            <input
                                class="text_pole margin0"
                                type="number"
                                step="1"
                                min="0"
                                value={p().depth}
                                onChange={(event) => {
                                    const n = event.currentTarget.valueAsNumber;
                                    if (Number.isFinite(n) && Number.isInteger(n) && n >= 0) props.onSet({ depth: n });
                                    else event.currentTarget.value = String(p().depth);
                                }}
                            />
                        </label>
                        <label class="">
                            <span>{t('Role')}</span>
                            <select
                                class="text_pole margin0"
                                aria-label={t('Role')}
                                value={p().role}
                                onChange={(event) =>
                                    props.onSet({ role: Number(event.currentTarget.value) as EntrySettings['role'] })
                                }
                            >
                                <For each={ROLES}>{(item) => <option value={item.value}>{t(item.label)}</option>}</For>
                            </select>
                        </label>
                    </Show>
                    <label>
                        <span>{t('Order')}</span>
                        <input
                            class="text_pole margin0"
                            type="number"
                            step="any"
                            value={p().order}
                            onChange={(event) => {
                                const n = event.currentTarget.valueAsNumber;
                                if (Number.isFinite(n)) props.onSet({ order: n });
                                else event.currentTarget.value = String(p().order);
                            }}
                        />
                    </label>
                </div>
                <div class="wb-settings-advanced">
                    <b>{t('Advanced settings')}</b>
                    <For each={visibleExtras()}>
                        {(extra) => (
                            <ExtraSentence
                                extra={extra}
                                settings={p()}
                                adding={adding() === extra.field}
                                onSet={props.onSet}
                                onAdded={() => setAdding(null)}
                            />
                        )}
                    </For>
                    <Show when={filterVisible()}>
                        <CharacterFilterSentence
                            filter={props.characterFilter}
                            adding={filtering()}
                            onAdding={setFiltering}
                            onChange={props.onFilter}
                        />
                    </Show>
                    <Show when={offered().length > 0 || !filterVisible()}>
                        <button
                            type="button"
                            class="menu_button margin0 whitespacenowrap wb-settings-more"
                            aria-expanded={list() === 'more' ? 'true' : 'false'}
                            onClick={() => toggle('more')}
                        >
                            {t('Add setting')}
                        </button>
                        <Show when={list() === 'more'}>
                            <span class="list-group wb-choices wb-choices-static">
                                <For each={offered()}>
                                    {(extra) => (
                                        <button
                                            type="button"
                                            class="list-group-item wb-choice"
                                            onClick={() => add(extra)}
                                        >
                                            {t(extra.menuLabel)}
                                        </button>
                                    )}
                                </For>
                                <Show when={!filterVisible()}>
                                    <button
                                        type="button"
                                        class="list-group-item wb-choice"
                                        onClick={() => {
                                            setList(null);
                                            setFiltering(true);
                                        }}
                                    >
                                        {t(CHARACTERS_MENU_LABEL)}
                                    </button>
                                </Show>
                            </span>
                        </Show>
                    </Show>
                </div>
            </div>
        </div>
    );
}
