/** @jsxImportSource @st/kit */
import { createStore, flush, reconcile } from 'solid-js';
import { Chips, Picker } from '@st/kit';
import type { ChipMenu, MenuAction, PickerOption, View } from '@st/kit';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import type { TagName, TagUse } from './types.ts';

/**
 * The tags on a character or group, in order; `skipped`: how many the controller left out (none once expanded). `use`:
 * a character's, once known; a group's or an unsaved character's tags have none.
 */
export type AssignedView = { tags: readonly (TagName & { use?: TagUse | undefined })[]; skipped: number };
export type AssignedPorts = {
    remove(this: void, id: string): void;
    /** Asks for every assigned tag, not only the first ones. */
    expand(this: void): void;
    /** Makes the character's use of tag `id` public or personal; rejects, with why, if that wasn't stored. */
    use?: ((this: void, id: string, isPublic: boolean) => Promise<void>) | undefined;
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
 * matches no tag makes a new one and assigns it. Options are by name, as the controller assigns by name. A character's
 * chip shows whether its use is public or personal, and its menu switches that.
 */
export function AssignTags(props: { list: Assigned; input: InputPorts; tags: AssignedPorts }): View {
    props.tags.expand();
    const assigned = () => props.list.view().tags;
    const search = async (term: string): Promise<PickerOption[]> => {
        const found = await props.input.search(term);
        // The assigned tags are options too, so their chips are drawn in their looks; the picker lists only the rest.
        return [...assigned().map(optionOf), ...found.map((tag) => optionOf({ name: tag.value, thing: tag.thing }))];
    };
    const chipMenu = (name: string): ChipMenu | undefined => {
        const tag = assigned().find((each) => each.name === name);
        const setUse = props.tags.use;
        if (tag?.use === undefined || setUse === undefined) return undefined;
        const { public: isPublic, switched } = tag.use;
        const label = isPublic
            ? switched
                ? text`${tag.name}: public on this character`
                : text`${tag.name}: public`
            : switched
              ? text`${tag.name}: personal on this character`
              : text`${tag.name}: personal`;
        const item: MenuAction = isPublic
            ? { label: text`Make personal on this character`, icon: 'personal', onPress: () => setUse(tag.id, false) }
            : { label: text`Make public on this character`, icon: 'public', onPress: () => setUse(tag.id, true) };
        return { icon: isPublic ? 'public' : 'personal', label, items: [item] };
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
            chipMenu={chipMenu}
        />
    );
}

/** The tags on a character, read only, as the collapsed character drawer shows them. */
export function TagBadges(props: { list: Assigned }): View {
    return (
        <Chips
            items={props.list.view().tags.map((tag) => ({ id: tag.id, label: text`${tag.name}`, look: tag.thing }))}
        />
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
