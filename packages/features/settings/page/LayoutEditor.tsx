/** @jsxImportSource @st/kit */
import {
    Button,
    Checkbox,
    Collection,
    Field,
    For,
    Note,
    NumberField,
    Row,
    Section,
    Select,
    Show,
    Stack,
    Switch,
    TextEditor,
    TextField,
} from '@st/kit';
import type { ItemProps, OnChange, Placement, View } from '@st/kit';
import { createSignal } from 'solid-js';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { DEFAULT_ORDER, EXAMPLES, HISTORY, LAYOUT_PLACES, isOn, isOverridable, isPlace } from '../prompt-layout.ts';
import type { LayoutRole, LayoutSection } from '../prompt-layout.ts';

const CONTENT = '{{content}}';
const IN_ORDER = '';
// Upstream's depth of a prompt newly put among the messages.
const NEW_DEPTH = 4;

const ROLES: Record<LayoutRole, Text> = { system: text`System`, user: text`User`, assistant: text`Character` };
const TYPES: Record<string, Text> = {
    normal: text`Sending a message`,
    continue: text`Continue`,
    impersonate: text`Impersonate`,
    swipe: text`Swipe`,
    regenerate: text`Regenerate`,
    quiet: text`Background requests`,
};

const nameOf = (section: LayoutSection): Text => {
    if (isPlace(section.id)) return LAYOUT_PLACES[section.id];
    const name = section.name?.trim() ?? '';
    return text`${(name === '' ? section.id : name) as Data}`;
};
const isNotes = (id: string) => id === 'extension_prompts_before' || id === 'extension_prompts_after';
const isMessages = (id: string) => id === HISTORY || id === EXAMPLES;

/** `section` with `changes`; a key given undefined is removed. */
function withChanges(section: LayoutSection, changes: { [K in keyof LayoutSection]?: LayoutSection[K] | undefined }) {
    return Object.fromEntries(
        Object.entries({ ...section, ...changes }).filter(([, value]) => value !== undefined),
    ) as unknown as LayoutSection;
}

/** `layout` without `id`; what was part of it goes where it was. */
export function withoutSection(layout: readonly LayoutSection[], id: string): LayoutSection[] {
    const removed = layout.find((section) => section.id === id);
    return layout.flatMap((section) => {
        if (section.id === id) return [];
        return section.parent === id
            ? [withChanges(section, { parent: removed?.parent, at: removed?.at, order: removed?.order })]
            : [section];
    });
}

export function movedSection(layout: readonly LayoutSection[], id: string, placement: Placement): LayoutSection[] {
    const moved = layout.filter((section) => section.id === id);
    const rest = layout.filter((section) => section.id !== id);
    const beside = 'before' in placement ? placement.before : placement.after;
    const at = rest.findIndex((section) => section.id === beside) + ('before' in placement ? 0 : 1);
    return [...rest.slice(0, at), ...moved, ...rest.slice(at)];
}

/** Whether `section` is `id` or part of it. */
function isWithin(layout: readonly LayoutSection[], section: LayoutSection, id: string): boolean {
    for (let at: LayoutSection | undefined = section; at !== undefined;) {
        if (at.id === id) return true;
        const { parent }: LayoutSection = at;
        at = layout.find((each) => each.id === parent);
    }
    return false;
}

function SectionFields(props: {
    layout: readonly LayoutSection[];
    section: LayoutSection;
    onChange: OnChange<readonly LayoutSection[]>;
}): View {
    const section = () => props.section;
    const id = () => section().id;
    const change = (changes: Parameters<typeof withChanges>[1]) =>
        props.onChange(props.layout.map((each) => (each.id === id() ? withChanges(each, changes) : each)));
    const own = () => !isPlace(id());
    const parents = () => [
        { value: IN_ORDER, label: text`In this order` },
        { value: HISTORY, label: text`Among the messages` },
        ...props.layout
            .filter((each) => !isPlace(each.id) && !isWithin(props.layout, each, id()))
            .map((each) => ({ value: each.id, label: text`Part of ${nameOf(each)}` })),
    ];
    const types = () => {
        const when = section().when;
        return when !== undefined && 'types' in when ? when.types : [];
    };
    const setType = (type: string, on: boolean) => {
        const next = Object.keys(TYPES).filter((each) => (each === type ? on : types().includes(each)));
        return change({ when: next.length === 0 ? undefined : { types: next } });
    };
    return (
        <Section title={nameOf(section())}>
            <Stack>
                <Field label={text`Send it`}>
                    <Switch
                        value={section().enabled !== false}
                        onChange={(on) => change({ enabled: on ? undefined : false })}
                    />
                </Field>
                <Show when={own()}>
                    <Field label={text`Name`}>
                        <TextField value={section().name ?? ''} onChange={(name) => change({ name })} />
                    </Field>
                    <Field label={text`Text`}>
                        <TextEditor
                            syntax="prompt"
                            value={section().text ?? ''}
                            onChange={(typed) => change({ text: typed })}
                        />
                    </Field>
                </Show>
                <Show when={isOverridable(id())}>
                    <Note text={text`Its text is under “System prompt” on this page.`} />
                    <Field label={text`A character can replace it with its own`}>
                        <Switch
                            value={section().noOverride !== true}
                            onChange={(on) => change({ noOverride: on ? undefined : true })}
                        />
                    </Field>
                </Show>
                <Show when={!isMessages(id())}>
                    <Show when={!isNotes(id())}>
                        <Field label={text`Sent as`}>
                            <Select
                                value={section().role ?? 'system'}
                                options={Object.entries(ROLES).map(([value, label]) => ({ value, label }))}
                                onChange={(role) =>
                                    change({ role: role === 'system' ? undefined : (role as LayoutRole) })
                                }
                            />
                        </Field>
                    </Show>
                    <Field label={text`Where`}>
                        <Select
                            value={section().parent ?? IN_ORDER}
                            options={parents()}
                            onChange={(parent) =>
                                change({
                                    parent: parent === IN_ORDER ? undefined : parent,
                                    at: parent === HISTORY ? (section().at ?? { fromEnd: NEW_DEPTH }) : undefined,
                                    order: parent === HISTORY ? section().order : undefined,
                                })
                            }
                        />
                    </Field>
                    <Show when={section().parent === HISTORY}>
                        <Field label={text`Messages after it`}>
                            <NumberField
                                min={0}
                                step={1}
                                value={section().at?.fromEnd ?? 0}
                                onChange={(fromEnd) => change({ at: { fromEnd: Math.max(0, Math.trunc(fromEnd)) } })}
                            />
                        </Field>
                        <Field label={text`Order among those at the same place, lower first`}>
                            <NumberField
                                step={1}
                                value={section().order ?? DEFAULT_ORDER}
                                onChange={(order) => change({ order: order === DEFAULT_ORDER ? undefined : order })}
                            />
                        </Field>
                    </Show>
                    <Show when={!own() || section().format !== undefined}>
                        <Field label={text`Text around it`} help={text`What is sent goes where ${CONTENT as Data} is.`}>
                            <TextEditor
                                syntax="prompt"
                                value={section().format ?? CONTENT}
                                validate={(typed) =>
                                    typed.trim() === '' || typed.includes(CONTENT)
                                        ? null
                                        : text`${CONTENT as Data} is missing.`
                                }
                                onChange={(format) =>
                                    change({ format: format.trim() === '' || format === CONTENT ? undefined : format })
                                }
                            />
                        </Field>
                    </Show>
                    <Show
                        when={section().when === undefined || types().length > 0}
                        fallback={
                            <Row>
                                <Note text={text`Only sent under a condition from the file it was imported from.`} />
                                <Button label={text`Always send it`} onPress={() => change({ when: undefined })} />
                            </Row>
                        }
                    >
                        <Field label={text`Only sent for`} help={text`With none chosen, for all.`}>
                            <Row>
                                <For each={Object.keys(TYPES)}>
                                    {(type) => (
                                        <Checkbox
                                            label={TYPES[type]!}
                                            value={types().includes(type)}
                                            onChange={(on) => setType(type, on)}
                                        />
                                    )}
                                </For>
                            </Row>
                        </Field>
                    </Show>
                </Show>
                <Show when={own()}>
                    <Button
                        label={text`Delete`}
                        icon="delete"
                        tone="danger"
                        onPress={() => props.onChange(withoutSection(props.layout, id()))}
                    />
                </Show>
            </Stack>
        </Section>
    );
}

/** Edits `prompt/layout`: its sections in order, and what is chosen of them. */
export function LayoutEditor(props: { setting: string; value: unknown; onChange: OnChange<unknown> }): View {
    const [selected, setSelected] = createSignal<string | null>(null);
    const layout = () => (Array.isArray(props.value) ? (props.value as readonly LayoutSection[]) : []);
    const chosen = () => layout().find((section) => section.id === selected());
    const item = (id: string): ItemProps => {
        const section = layout().find((each) => each.id === id);
        if (section === undefined) return { title: text`${id as Data}` };
        const parent = layout().find((each) => each.id === section.parent);
        const where =
            parent === undefined
                ? undefined
                : parent.id === HISTORY
                  ? text`Among the messages, ${section.at?.fromEnd ?? 0} from the end`
                  : text`Part of ${nameOf(parent)}`;
        return { title: nameOf(section), badges: isOn(layout(), section) ? [] : [text`Off`], meta: where };
    };
    const add = async () => {
        let n = 1;
        while (layout().some((section) => section.id === `prompt_${n}`)) n++;
        const id = `prompt_${n}`;
        const at = layout().findIndex((section) => section.id === (selected() ?? HISTORY));
        const next = [...layout()];
        next.splice(at === -1 ? next.length : selected() === null ? at : at + 1, 0, {
            id,
            name: 'New prompt',
            text: '',
        });
        await props.onChange(next);
        setSelected(id);
    };
    return (
        <Stack>
            <Collection
                label={text`Prompts, in the order they are sent`}
                items={layout().map((section) => section.id)}
                item={item}
                selected={selected()}
                onSelect={setSelected}
                onReorder={(id, placement) => props.onChange(movedSection(layout(), id, placement))}
            />
            <Row>
                <Button label={text`Add a prompt`} icon="add" onPress={add} />
            </Row>
            <Show when={chosen()}>
                {(section) => <SectionFields layout={layout()} section={section()} onChange={props.onChange} />}
            </Show>
        </Stack>
    );
}
