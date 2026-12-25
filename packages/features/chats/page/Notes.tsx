/** @jsxImportSource @st/kit */
import { createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import {
    Button,
    Dialog,
    Field,
    For,
    Form,
    Note,
    NumberField,
    Section,
    Select,
    Show,
    Stack,
    Status,
    Switch,
    TextEditor,
} from '@st/kit';
import type { View } from '@st/kit';
import { isText, text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import type { Held } from '../protocol.ts';
import { done } from './model.ts';
import type { ChatPage } from './model.ts';
import type { Reach } from './ports.ts';

const PREFIX = 'note:';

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
const NEW: Partial<NoteHeld> = { position: 'chat' };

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
const REACHES: Record<Reach, Text> = {
    following: text`Everything that follows, on every line`,
    beside: text`Only this line`,
};

const TITLE_LENGTH = 60;
const titleOf = (held: string): Text => {
    const [first = ''] = held.trim().split('\n');
    if (first === '') return text`New note`;
    return text`${(first.length > TITLE_LENGTH ? `${first.slice(0, TITLE_LENGTH)}…` : first) as Data}`;
};

/** The notes that apply at one state: `at` a message, null the start. A change applies from there on. */
export function Notes(props: { page: ChatPage; at: string | null; onClose: () => void }): View {
    const page = untrack(() => props.page);
    const at = untrack(() => props.at);
    const { notes } = page.ports;
    const { history } = page.line;
    let isOpen = true;
    onCleanup(() => {
        isOpen = false;
    });

    const [held, setHeld] = createSignal<readonly Held[] | null>(null);
    const [added, setAdded] = createSignal<readonly string[]>([]);
    const [failure, setFailure] = createSignal<Text | null>(null);
    const [others, setOthers] = createSignal<number | null>(null);
    const [reach, setReach] = createSignal<Reach>(notes.reaches[0]!);
    const read = async () => {
        try {
            const now = await notes.read(history, at, PREFIX);
            if (isOpen) setHeld(now);
        } catch (error) {
            if (isOpen) setFailure(isText(error) ? error : text`${String(error) as Data}`);
        }
    };
    void read();
    void notes.others(history, at).then((count) => {
        if (isOpen) setOthers(count);
    });

    const keys = createMemo(
        () => {
            const known = held()?.map(({ key }) => key) ?? [];
            return [...known, ...added().filter((key) => !known.includes(key))];
        },
        { equals: (a, b) => a.join() === b.join() },
    );
    const storedAt = (key: string) => held()?.find((each) => each.key === key)?.value as Partial<NoteHeld> | undefined;
    const change = async (payload: { set?: Record<string, unknown>; unset?: string[] }) => {
        await done(notes.change(page.client, { history, at, reach: reach(), ...payload }));
        await read();
    };
    const from = (): Text => {
        const number = page.rows().find((row) => row.message?.message === at)?.number;
        if (at === null) return text`These notes apply at the start. A change applies to everything that follows it.`;
        return number == null
            ? text`These notes apply at this message. A change applies from here on.`
            : text`These notes apply at message #${number}. A change applies from here on.`;
    };
    return (
        <Dialog
            title={text`Notes`}
            onClose={props.onClose}
            actions={
                <Button
                    label={text`Add a note`}
                    icon="add"
                    onPress={() => void setAdded((now) => [...now, `${PREFIX}${page.ports.newId()}`])}
                />
            }
        >
            <Stack>
                <Note text={from()} />
                <Show when={others()}>{(count) => <Note text={text`Lines this also applies to: ${count()}`} />}</Show>
                <Show when={notes.reaches.length > 1}>
                    <Select
                        label={text`Changes apply to`}
                        value={reach()}
                        options={notes.reaches.map((value) => ({ value, label: REACHES[value] }))}
                        onChange={(value) => void setReach(value as Reach)}
                    />
                </Show>
                <Show when={failure()}>{(why) => <Status tone="error" text={why()} />}</Show>
                <Show when={held() === null && failure() === null}>
                    <Note text={text`Loading…`} />
                </Show>
                <Show when={held() !== null && keys().length === 0}>
                    <Note text={text`There are none here. A note is text that goes into every prompt from here on.`} />
                </Show>
                <For each={keys()}>
                    {(key) => (
                        <OneNote
                            stored={() => storedAt(key)}
                            onSave={(note) => change({ set: { [key]: note } })}
                            onRemove={async () => {
                                if (storedAt(key) !== undefined) await change({ unset: [key] });
                                setAdded((now) => now.filter((each) => each !== key));
                            }}
                        />
                    )}
                </For>
            </Stack>
        </Dialog>
    );
}

function OneNote(props: {
    /** What it leaves out has its default; undefined while the note is new. */
    stored: () => Partial<NoteHeld> | undefined;
    onSave: (note: Partial<NoteHeld>) => Promise<void>;
    onRemove: () => Promise<void>;
}): View {
    const [isOpen, setOpen] = createSignal(untrack(() => props.stored()) === undefined);
    const [changed, setChanged] = createSignal<Partial<NoteHeld>>({});
    const partial = () => ({ ...(props.stored() ?? NEW), ...changed() });
    const note = (): NoteHeld => ({ ...DEFAULTS, ...partial() });
    const set = (change: Partial<NoteHeld>) => {
        setChanged((now) => ({ ...now, ...change }));
    };
    return (
        <Section
            title={titleOf(props.stored()?.text ?? '')}
            collapsible
            open={isOpen()}
            onOpenChange={(open) => void setOpen(open)}
        >
            <Form
                submitLabel={text`Save`}
                onSubmit={async () => {
                    const saved = changed();
                    await props.onSave(partial());
                    // What was changed meanwhile isn't saved yet.
                    if (changed() === saved) setChanged({});
                }}
                actions={<Button label={text`Remove`} icon="delete" tone="danger" onPress={props.onRemove} />}
            >
                <Field label={text`Text`}>
                    <TextEditor value={note().text} syntax="prompt" onChange={(value) => set({ text: value })} />
                </Field>
                <Field label={text`Place in the prompt`}>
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
            </Form>
        </Section>
    );
}
