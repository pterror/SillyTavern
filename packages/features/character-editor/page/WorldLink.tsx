/** @jsxImportSource @st/kit */
import { createMemo, createSignal } from 'solid-js';
import { Field, Picker, Section, Show } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Lorebook } from '../protocol.ts';

// The lorebooks a character links to: the main one and the others. `all`: those it can link to.
export type LinkedLorebooks = {
    all: () => readonly Lorebook[];
    main: () => Lorebook | null;
    others: () => readonly Lorebook[];
    // By id; null: none.
    linkMain: (lorebook: string | null) => Promise<void>;
    linkOthers: (lorebooks: readonly string[]) => Promise<void>;
};

// The Primary Lorebook picker's option for none; no lorebook has this id.
const NONE = '';

const optionOf = ({ id, name }: Lorebook) => ({ id, label: text`${name}` });
// `linked` may have some that `all` hasn't yet.
const withLinked = (all: readonly Lorebook[], linked: readonly Lorebook[]) => [
    ...linked.filter(({ id }) => !all.some((each) => each.id === id)),
    ...all,
];

// The character's linked lorebooks in a section closed at first. Its pickers list every lorebook, so they are drawn only
// while it is open.
export function WorldLink(props: { lorebooks: LinkedLorebooks }) {
    const [open, setOpen] = createSignal(false);
    const main = () => props.lorebooks.main();
    const title = () => {
        const linked = main();
        return linked === null ? text`World: none` : text`World: ${linked.name}`;
    };
    return (
        <Section title={title()} collapsible open={open()} onOpenChange={setOpen}>
            <Show when={open()}>
                <Pickers lorebooks={props.lorebooks} />
            </Show>
        </Section>
    );
}

function Pickers(props: { lorebooks: LinkedLorebooks }) {
    const main = () => props.lorebooks.main();
    const others = () => props.lorebooks.others();
    const all = createMemo(() => props.lorebooks.all());
    const mainOptions = createMemo(() => {
        const linked = main();
        return [{ id: NONE, label: text`None` }, ...withLinked(all(), linked === null ? [] : [linked]).map(optionOf)];
    });
    const otherOptions = createMemo(() =>
        withLinked(all(), others())
            .filter(({ id }) => id !== main()?.id)
            .map(optionOf),
    );
    return (
        <>
            <Field label={text`Primary World`}>
                <Picker
                    value={main()?.id ?? NONE}
                    options={mainOptions()}
                    onChange={(id) => props.lorebooks.linkMain(id === NONE ? null : id)}
                />
            </Field>
            <Field label={text`Additional Worlds`}>
                <Picker
                    multiple
                    value={others().map(({ id }) => id)}
                    options={otherOptions()}
                    onChange={(ids) => props.lorebooks.linkOthers(ids)}
                />
            </Field>
        </>
    );
}
