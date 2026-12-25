/** @jsxImportSource @st/kit */
import { createSignal, untrack } from 'solid-js';
import {
    Button,
    Field,
    For,
    Note,
    NumberField,
    Popover,
    Row,
    Section,
    Select,
    Show,
    Stack,
    Switch,
    TextEditor,
} from '@st/kit';
import type { View } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { OUTSIDE_MEDIA } from '../protocol.ts';
import type { CHANGES_SHOWN } from '../protocol.ts';
import type { ChatPage } from './model.ts';

/** How one kind of thing that states hold is shown wherever a state changes it. `value`: undefined when it ends there. */
type Kind = {
    readonly title: (value: unknown, above: unknown) => Text;
    /** Controls for its value, changing it as they are used; without them it can only be taken away. */
    readonly controls?: (props: { value: () => unknown; set: (value: unknown, about: Text) => Promise<void> }) => View;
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
const firstLineOf = (note: unknown): Data => {
    const [first = ''] = ((note as Partial<NoteHeld> | undefined)?.text ?? '').trim().split('\n');
    return (first.length > TITLE_LENGTH ? `${first.slice(0, TITLE_LENGTH)}…` : first) as Data;
};
const noteTitle = (value: unknown, above: unknown): Text => {
    if (value === undefined) return text`Note ends here: ${firstLineOf(above)}`;
    const first = firstLineOf(value);
    if (first === '') return text`New note`;
    return (value as Partial<NoteHeld>).off === true ? text`Note, turned off: ${first}` : text`Note: ${first}`;
};

function NoteControls(props: { value: () => unknown; set: (value: unknown, about: Text) => Promise<void> }): View {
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

const KINDS: Record<(typeof CHANGES_SHOWN)[number], Kind> = {
    'note:': { title: noteTitle, controls: NoteControls },
    [OUTSIDE_MEDIA]: {
        title: (value) =>
            value === true
                ? text`Pictures from other sites are shown`
                : text`Pictures from other sites don’t show from here on`,
    },
};
const kindOf = (key: string): Kind | undefined =>
    Object.entries(KINDS).find(([beginning]) => key.startsWith(beginning))?.[1];

const titleOf = (page: ChatPage, id: string): Text =>
    kindOf(page.changes.placeOf(id).key)?.title(page.changes.valueOf(id), page.changes.above(id)) ?? text``;

/** What the state `at` changes: its message, or null for the start. Each is opened and changed in place. */
export function Changes(props: { page: ChatPage; at: string | null }): View {
    return <For each={props.page.changes.at(props.at)}>{(id) => <OneChange page={props.page} id={id} />}</For>;
}

function OneChange(props: { page: ChatPage; id: string }): View {
    const [page, id] = untrack(() => [props.page, props.id] as const);
    const { changes } = page;
    const Controls = kindOf(changes.placeOf(id).key)?.controls;
    const set = (value: unknown, about: Text) => changes.set(changes.placeOf(id), value, about);
    const isHeld = () => changes.valueOf(id) !== undefined;
    return (
        <Section
            title={titleOf(page, id)}
            collapsible
            open={changes.isOpen(id)}
            onOpenChange={(open) => changes.setOpen(id, open)}
        >
            <Show when={isHeld()}>{Controls && <Controls value={() => changes.valueOf(id)} set={set} />}</Show>
            <Row>
                <Show
                    when={isHeld()}
                    fallback={
                        <Button
                            label={text`Keep it from here on`}
                            icon="undo"
                            onPress={() => set(changes.above(id), text`It goes on applying.`)}
                        />
                    }
                >
                    <Button
                        label={text`Remove from here on`}
                        icon="delete"
                        tone="danger"
                        onPress={() => set(undefined, text`It no longer applies from there on.`)}
                    />
                </Show>
            </Row>
        </Section>
    );
}

/** The list of what applies at the end of the line, each leading to the state that says it. */
export function Applying(props: { page: ChatPage; onClose: () => void }): View {
    const page = untrack(() => props.page);
    const { changes } = page;
    const rowOf = (at: string | null) => page.rows().find(({ message }) => message !== null && message.message === at);
    const go = (id: string) => {
        const { at } = changes.placeOf(id);
        const row = at === null ? page.rows()[0] : rowOf(at);
        changes.setOpen(id, true);
        if (row) page.reveal(row.key);
        props.onClose();
    };
    const sinceOf = (id: string): Text => {
        const { at } = changes.placeOf(id);
        const number = at === null ? null : rowOf(at)?.number;
        if (at === null) return text`From the start`;
        return number == null ? text`From further up` : text`From message #${number}`;
    };
    return (
        <Popover title={text`What applies here`} onClose={props.onClose}>
            <Stack>
                <For each={changes.applying()} fallback={<Note text={text`Nothing is set on this line.`} />}>
                    {(id) => (
                        <Row>
                            <Button label={titleOf(page, id)} onPress={() => go(id)} />
                            <Note text={sinceOf(id)} />
                        </Row>
                    )}
                </For>
            </Stack>
        </Popover>
    );
}
