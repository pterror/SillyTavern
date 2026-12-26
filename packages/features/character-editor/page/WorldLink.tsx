/** @jsxImportSource @st/kit */
import { createSignal } from 'solid-js';
import { Field, Picker, Section } from '@st/kit';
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

// The character's linked lorebooks in a section closed at first.
export function WorldLink(props: { lorebooks: LinkedLorebooks }) {
    const [open, setOpen] = createSignal(false);
    const main = () => props.lorebooks.main();
    const others = () => props.lorebooks.others();
    const title = () => {
        const linked = main();
        return linked === null ? text`World: none` : text`World: ${linked.name}`;
    };
    const mainOptions = () => {
        const linked = main();
        return [
            { id: NONE, label: text`None` },
            ...withLinked(props.lorebooks.all(), linked === null ? [] : [linked]).map(optionOf),
        ];
    };
    return (
        <Section title={title()} collapsible open={open()} onOpenChange={setOpen}>
            <Field label={text`Primary Lorebook`}>
                <Picker
                    value={main()?.id ?? NONE}
                    options={mainOptions()}
                    onChange={(id) => props.lorebooks.linkMain(id === NONE ? null : id)}
                />
            </Field>
            <Field label={text`Additional Lorebooks`}>
                <Picker
                    multiple
                    value={others().map(({ id }) => id)}
                    options={withLinked(props.lorebooks.all(), others())
                        .filter(({ id }) => id !== main()?.id)
                        .map(optionOf)}
                    onChange={(ids) => props.lorebooks.linkOthers(ids)}
                />
            </Field>
        </Section>
    );
}
