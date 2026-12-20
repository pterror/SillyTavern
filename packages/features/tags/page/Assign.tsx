/** @jsxImportSource @st/kit */
import { createStore, flush, reconcile } from 'solid-js';
import { Badge, For, Name, Picker, Row, Show } from '@st/kit';
import type { PickerOption, View } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import type { TagName } from './types.ts';

/** The tags on a character or group, in order; `skipped`: how many the controller left out (none once expanded). */
export type AssignedView = { tags: readonly TagName[]; skipped: number };
export type AssignedPorts = {
    remove(this: void, id: string): void;
    /** Asks for every assigned tag, not only the first ones. */
    expand(this: void): void;
};
export type TagSuggestion = { value: Data; thing?: string | undefined };
export type InputPorts = {
    /** Tags named like `term` that aren't assigned yet. */
    search(this: void, term: string): Promise<TagSuggestion[]>;
    /** Assigns the tag named `name`, creating it first if there is none. */
    choose(this: void, name: string): Promise<void>;
};

export function createAssigned() {
    const [state, setState] = createStore<AssignedView>({ tags: [], skipped: 0 });
    return {
        view: () => state,
        show: (view: AssignedView) => {
            flush(() => setState(reconcile(view, 'id')));
        },
    };
}
export type Assigned = ReturnType<typeof createAssigned>;

const optionOf = (tag: { name: Data; thing?: string | undefined }): PickerOption => ({
    id: tag.name,
    label: text`${tag.name}`,
    look: tag.thing,
});

/**
 * A character's or group's tags: chips for those it has, and a field that searches the others; what is typed and
 * matches no tag makes a new one and assigns it. Options are by name, as the controller assigns by name.
 */
export function AssignTags(props: { list: Assigned; input: InputPorts; tags: AssignedPorts }): View {
    props.tags.expand();
    const assigned = () => props.list.view().tags;
    const search = async (term: string): Promise<PickerOption[]> => {
        const found = await props.input.search(term);
        // The assigned tags are options too, so their chips are drawn in their looks; the picker lists only the rest.
        return [...assigned().map(optionOf), ...found.map((tag) => optionOf({ name: tag.value, thing: tag.thing }))];
    };
    const change = async (next: readonly string[]) => {
        const now = assigned();
        const names = new Set(now.map((tag) => tag.name as string));
        for (const tag of now) if (!next.includes(tag.name)) props.tags.remove(tag.id);
        for (const name of next) if (!names.has(name)) await props.input.choose(name);
    };
    return (
        <Picker
            label={text`Tags`}
            multiple
            options={{ search }}
            value={assigned().map((tag) => tag.name)}
            placeholder={text`Search or create tags`}
            onChange={change}
            onTyped={(name) => props.input.choose(name)}
        />
    );
}

/** The tags on a character, read only, as the collapsed character drawer shows them. */
export function TagBadges(props: { list: Assigned }): View {
    return (
        <Row>
            <For each={props.list.view().tags}>
                {(tag) => (
                    <Show when={tag.thing} fallback={<Badge text={text`${tag.name}`} />}>
                        {(thing) => <Name name={tag.name} thing={thing()} />}
                    </Show>
                )}
            </For>
        </Row>
    );
}

/** A field that finds a tag, or makes one from what is typed, and hands it to `input.choose` (bulk tagging). */
export function FindTag(props: { input: InputPorts }): View {
    const search = async (term: string): Promise<PickerOption[]> =>
        (await props.input.search(term)).map((tag) => optionOf({ name: tag.value, thing: tag.thing }));
    return (
        <Picker
            label={text`Add a tag`}
            options={{ search }}
            value={null}
            placeholder={text`Search or create tags`}
            onChange={(name) => props.input.choose(name)}
            onTyped={(name) => props.input.choose(name)}
        />
    );
}
