/** @jsxImportSource @st/kit */
import { createSignal } from 'solid-js';
import { Button, Field, Note, NumberField, Row, Section, Select, Show, Switch, TextEditor } from '@st/kit';
import type { View } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { FACT, LOREBOOK, OUTSIDE_MEDIA, PRESENT, STATEMENT, TIMED } from '../protocol.ts';
import type { About } from '../protocol.ts';
import type { ChatPage } from './model.ts';

/** A change under a key. `value`: undefined when it ends there; `above`: what applied before it. */
type Told = { readonly key: string; readonly value: unknown; readonly above: unknown; readonly name: Text };
type ControlProps = {
    page: ChatPage;
    /** The change, as `LineChanges` names it. */
    id: string;
    value: () => unknown;
    set: (value: unknown, about: Text) => Promise<void>;
};

/** How one kind of thing that states hold is shown wherever a state changes it. */
export type Kind = {
    /** What the change is. `name`: what the key is about, where it is about a thing. */
    readonly title: (told: Told) => Text;
    /** What applies because of it, if `title` doesn't say that by itself. */
    readonly applying?: (told: Told) => Text;
    /** Whether it says nothing yet, so that it shows only while it is open. */
    readonly isBlank?: (told: Told) => boolean;
    /** Controls for its value, changing it as they are used; without them it can only be taken away. */
    readonly controls?: (props: ControlProps) => View;
};

// A note as `src/notes.js` keeps it; what it leaves out is as in DEFAULTS there.
type NoteHeld = {
    text: string;
    position: 'before' | 'after' | 'chat' | 'none';
    depth: number;
    role: 'system' | 'user' | 'assistant';
    scan: boolean;
    every: number;
    off?: boolean;
};
const DEFAULTS: NoteHeld = { text: '', position: 'after', depth: 4, role: 'system', scan: false, every: 1 };
export const NEW_NOTE: Partial<NoteHeld> = { position: 'chat' };

const POSITIONS = [
    { value: 'chat', label: text`Among the messages` },
    { value: 'before', label: text`Before the main prompt` },
    { value: 'after', label: text`After the main prompt` },
    { value: 'none', label: text`Not sent, only looked through for lorebook keys` },
];
const ROLES = [
    { value: 'system', label: text`System` },
    { value: 'user', label: text`User` },
    { value: 'assistant', label: text`Assistant` },
];

const TITLE_LENGTH = 60;
const firstLineOf = (value: unknown): Data => {
    const written = typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value);
    const [first = ''] = written.trim().split('\n');
    return (first.length > TITLE_LENGTH ? `${first.slice(0, TITLE_LENGTH)}…` : first) as Data;
};

const noteText = (note: unknown): Data => firstLineOf((note as Partial<NoteHeld> | undefined)?.text ?? '');
const noteTitle = ({ value, above }: Told): Text => {
    const [first, before] = [noteText(value), noteText(above)];
    if (first === '') return before === '' ? text`New note` : text`Note ends here: ${before}`;
    return (value as Partial<NoteHeld>).off === true ? text`Note, turned off: ${first}` : text`Note: ${first}`;
};

function NoteControls(props: ControlProps): View {
    const [isMoreOpen, setMoreOpen] = createSignal(false);
    const held = () => props.value() as Partial<NoteHeld>;
    const note = (): NoteHeld => ({ ...DEFAULTS, ...held() });
    const set = (change: Partial<NoteHeld>) => props.set({ ...held(), ...change }, text`The note was changed.`);
    return (
        <>
            <TextEditor
                label={text`Text`}
                value={note().text}
                syntax="prompt"
                placeholder={text`Goes into every prompt from here on`}
                onChange={(value) => set({ text: value })}
            />
            <Section
                title={text`Place in the prompt`}
                collapsible
                open={isMoreOpen()}
                onOpenChange={(open) => void setMoreOpen(open)}
            >
                <Field label={text`Where`}>
                    <Select
                        value={note().position}
                        options={POSITIONS}
                        onChange={(value) => set({ position: value as NoteHeld['position'] })}
                    />
                </Field>
                <Show when={note().position === 'chat'}>
                    <Field label={text`Messages below it`}>
                        <NumberField value={note().depth} min={0} onChange={(value) => set({ depth: value })} />
                    </Field>
                    <Field label={text`Said by`}>
                        <Select
                            value={note().role}
                            options={ROLES}
                            onChange={(value) => set({ role: value as NoteHeld['role'] })}
                        />
                    </Field>
                </Show>
                <Field label={text`Sent with every how many of your messages`}>
                    <NumberField value={note().every} min={1} onChange={(value) => set({ every: value })} />
                </Field>
                <Field label={text`Brings up lorebook entries`}>
                    <Switch value={note().scan} onChange={(value) => set({ scan: value })} />
                </Field>
                <Field label={text`In use`}>
                    <Switch value={note().off !== true} onChange={(value) => set({ off: !value })} />
                </Field>
            </Section>
        </>
    );
}

export type PresentHeld = { order?: number; muted?: boolean };
const isMuted = (value: unknown) => (value as PresentHeld | undefined)?.muted === true;

const presentTitle = ({ value, above, name }: Told): Text => {
    if (value === undefined) return text`${name} leaves`;
    if (above === undefined) return isMuted(value) ? text`${name} is here, muted` : text`${name} is here`;
    const orderOf = (held: unknown) => (held as PresentHeld).order;
    if (isMuted(value) === isMuted(above))
        return orderOf(value) === orderOf(above) ? text`${name}` : text`${name} has another place in the order`;
    return isMuted(value) ? text`${name} is muted` : text`${name} is no longer muted`;
};

function PresentControls(props: ControlProps): View {
    const place = () => props.page.changes.placeOf(props.id);
    const past = (side: 'earlier' | 'later') =>
        props.page.changes.orderPast(place(), (props.value() as PresentHeld).order ?? Infinity, side);
    const move = (to: number) =>
        props.set({ ...(props.value() as PresentHeld), order: to }, text`The order was changed.`);
    const character = () => place().key.slice(PRESENT.length);
    return (
        <>
            <Field label={text`Muted: replies only when you choose them`}>
                <Switch
                    value={isMuted(props.value())}
                    onChange={(muted) =>
                        props.set(
                            { ...(props.value() as PresentHeld), muted },
                            muted ? text`They are muted from there on.` : text`They are no longer muted.`,
                        )
                    }
                />
            </Field>
            <Row>
                <Show when={past('earlier') !== null}>
                    <Button label={text`Earlier in the order`} icon="earlier" onPress={() => move(past('earlier')!)} />
                </Show>
                <Show when={past('later') !== null}>
                    <Button label={text`Later in the order`} icon="later" onPress={() => move(past('later')!)} />
                </Show>
                <Button
                    label={text`Edit character`}
                    icon="character"
                    onPress={() => props.page.ports.editCharacter(character())}
                />
            </Row>
        </>
    );
}

const lorebookTitle = ({ value, name }: Told): Text =>
    value === undefined ? text`Lorebook no longer in use: ${name}` : text`Lorebook: ${name}`;

const timedTitle = ({ key, value, name }: Told): Text => {
    if (key.startsWith(`${TIMED}cooldown:`))
        return value === undefined
            ? text`${name} can be brought up again`
            : text`${name} can’t be brought up for a while`;
    return value === undefined ? text`${name} no longer stays in prompts` : text`${name} stays in prompts for a while`;
};

const factName = (key: string): Data => {
    const about = key.slice(FACT.length);
    return about.slice(about.indexOf(':') + 1) as Data;
};
const factTitle = ({ key, value, name }: Told): Text =>
    value === undefined
        ? text`${name}: ${factName(key)} no longer applies`
        : text`${name}: ${factName(key)} is ${firstLineOf(value)}`;

/** Controls for a value that is a text, a number or a switch, as it is; any other is only shown. */
function ValueControls(props: ControlProps): View {
    const set = (value: unknown) => props.set(value, text`It was changed from there on.`);
    const value = () => props.value();
    return (
        <>
            <Show when={typeof value() === 'string'}>
                <TextEditor
                    label={text`Text`}
                    value={value() as string}
                    syntax="prompt"
                    placeholder={text`Applies from here on`}
                    onChange={set}
                />
            </Show>
            <Show when={typeof value() === 'number'}>
                <Field label={text`Value`}>
                    <NumberField value={value() as number} step={0.1} onChange={set} />
                </Field>
            </Show>
            <Show when={typeof value() === 'boolean'}>
                <Field label={text`On`}>
                    <Switch value={value() as boolean} onChange={set} />
                </Field>
            </Show>
            <Show when={typeof value() === 'object' && value() !== null}>
                <Note text={text`${JSON.stringify(value()) as Data}`} />
            </Show>
        </>
    );
}

/** What prompts read from the state itself, by key (`chatMetadata` in src). `fresh`: its value as it is added. */
export const PLAIN: Readonly<Record<string, { readonly label: Text; readonly fresh: unknown }>> = {
    scenario: { label: text`Scenario in place of the characters’`, fresh: '' },
    mes_example: { label: text`Example messages in place of the characters’`, fresh: '' },
    system_prompt: { label: text`Main prompt in place of the character’s`, fresh: '' },
    cfg_guidance_scale: { label: text`Guidance scale (text completion)`, fresh: 1 },
    cfg_negative_prompt: { label: text`Negative prompt (text completion)`, fresh: '' },
    cfg_positive_prompt: { label: text`Positive prompt (text completion)`, fresh: '' },
    cfg_prompt_insertion_depth: { label: text`Messages below the guidance prompts`, fresh: 1 },
    cfg_prompt_separator: { label: text`Separator of the guidance prompts`, fresh: '' },
    cfg_groupchat_individual_chars: { label: text`Guidance by each character’s own settings`, fresh: true },
};
const plainTitle = ({ key, value }: Told): Text => {
    const { label } = PLAIN[key]!;
    if (value === undefined) return text`${label}: ends here`;
    const first = firstLineOf(value);
    return first === '' ? label : text`${label}: ${first}`;
};

const settingTitle = ({ value, name }: Told): Text =>
    value === undefined ? text`No longer set from here on: ${name}` : text`Setting: ${name}`;
/** The setting a statement (`src/settings-cascade.js`) is about, by its key `stmt:<aspect>:<setting>`. */
const settingOf = (key: string) => key.split(':').slice(2).join(':');
const settingName = (page: ChatPage, key: string, value: unknown): Text => {
    const setting = settingOf(key);
    const label = page.ports.settingLabel(setting) ?? text``;
    const to = (value as { value?: unknown } | undefined)?.value;
    const persona = setting === 'persona' ? page.changes.about(`${PRESENT}${String(to)}`)?.name : null;
    const shown = persona ?? firstLineOf(to);
    return shown === '' ? label : text`${label}: ${shown}`;
};

function SettingControls(props: ControlProps): View {
    const statement = () => props.value() as { value?: unknown };
    return (
        <Show when={!props.page.changes.placeOf(props.id).key.endsWith(':persona')}>
            <ValueControls
                page={props.page}
                id={props.id}
                value={() => statement().value}
                set={(value, about) => props.set({ ...statement(), value }, about)}
            />
        </Show>
    );
}

const KINDS: readonly (readonly [beginning: string, kind: Kind])[] = [
    [
        'note:',
        {
            title: noteTitle,
            isBlank: ({ value, above }) => noteText(value) === '' && noteText(above) === '',
            controls: NoteControls,
        },
    ],
    [
        PRESENT,
        {
            title: presentTitle,
            applying: ({ value, name }) => (isMuted(value) ? text`${name}, muted` : name),
            controls: PresentControls,
        },
    ],
    [LOREBOOK, { title: lorebookTitle }],
    [TIMED, { title: timedTitle }],
    [FACT, { title: factTitle, controls: ValueControls }],
    [STATEMENT, { title: settingTitle, controls: SettingControls }],
    [
        OUTSIDE_MEDIA,
        {
            title: ({ value }) =>
                value === true
                    ? text`Pictures from other sites are shown`
                    : text`Pictures from other sites don’t show from here on`,
        },
    ],
];
const PLAIN_KIND: Kind = { title: plainTitle, controls: ValueControls };

/** Null for what the app doesn't know, such as what an imported chat holds for another app: its key is never shown. */
export const kindOf = (page: ChatPage, key: string): Kind | null => {
    if (Object.hasOwn(PLAIN, key)) return PLAIN_KIND;
    if (key.startsWith(STATEMENT) && page.ports.settingLabel(settingOf(key)) === null) return null;
    return KINDS.find(([beginning]) => key.startsWith(beginning))?.[1] ?? null;
};

const UNKNOWN = {
    [PRESENT]: text`Somebody unknown`,
    [LOREBOOK]: text`unknown`,
    [TIMED]: text`An unknown entry`,
    [FACT]: text`Something unknown`,
};

/** What a key is about: the thing's name, or a setting with its value. */
export function nameOf(page: ChatPage, key: string, about: About | undefined, value: unknown): Text {
    if (key.startsWith(STATEMENT)) return settingName(page, key, value);
    const unknown = Object.entries(UNKNOWN).find(([beginning]) => key.startsWith(beginning))?.[1] ?? text``;
    const name = about?.name == null ? unknown : text`${about.name}`;
    return about?.isGone === true ? text`${name} (deleted)` : name;
}
