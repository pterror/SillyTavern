/** @jsxImportSource @st/kit */
import { createEffect } from 'solid-js';
import { Picker } from '@st/kit';
import type { ChipMenu, MenuAction, PickerOption, View } from '@st/kit';
import { useTab } from '@st/page/app';
import { text } from '@st/protocol/text';
import { ON_VIEW } from '../protocol.ts';
import type { Made, OnView, Tag, Use } from '../protocol.ts';
import { done, findTags, optionOf } from './ask.ts';

type Assigned = { tag: Tag; use: Use };

/**
 * Chips for the tags of a character, and a field that searches the others; what is typed and matches no tag makes a new
 * one. A chip shows whether that use is public or personal, and its menu switches that.
 */
function TagsField(props: {
    tags: readonly Assigned[];
    search: (term: string) => Promise<readonly Tag[]>;
    add: (name: string) => Promise<unknown>;
    remove: (id: string) => Promise<unknown>;
    setUse: (id: string, isPublic: boolean) => PromiseLike<unknown> | void;
}): View {
    const search = async (term: string): Promise<PickerOption[]> => {
        const found = await props.search(term);
        // The assigned tags are options too, so their chips are drawn in their looks; the picker lists only the rest.
        return [...props.tags.map(({ tag }) => optionOf(tag)), ...found.map(optionOf)];
    };
    const chipMenu = (name: string): ChipMenu | undefined => {
        const assigned = props.tags.find(({ tag }) => tag.name === name);
        if (assigned === undefined) return undefined;
        const {
            tag,
            use: { public: isPublic, switched },
        } = assigned;
        const label = isPublic
            ? switched
                ? text`${tag.name}: public on this character`
                : text`${tag.name}: public`
            : switched
              ? text`${tag.name}: personal on this character`
              : text`${tag.name}: personal`;
        const item: MenuAction = isPublic
            ? {
                  label: text`Make personal on this character`,
                  icon: 'personal',
                  onPress: () => props.setUse(tag.id, false),
              }
            : { label: text`Make public on this character`, icon: 'public', onPress: () => props.setUse(tag.id, true) };
        return { icon: isPublic ? 'public' : 'personal', label, items: [item] };
    };
    const change = async (next: readonly string[]) => {
        const now = props.tags.map(({ tag }) => tag);
        const names = new Set<string>(now.map((tag) => tag.name));
        for (const tag of now) if (!next.includes(tag.name)) await props.remove(tag.id);
        for (const name of next) if (!names.has(name)) await props.add(name);
    };
    return (
        <Picker
            label={text`Tags`}
            multiple
            options={{ search }}
            value={props.tags.map(({ tag }) => tag.name)}
            placeholder={text`Search or create tags`}
            onChange={change}
            onTyped={props.add}
            chipMenu={chipMenu}
        />
    );
}

/** The tags of a character, by its id. Shown once per tab. */
export function CharacterTags(props: { character: string }): View {
    const { client } = useTab();
    const view = client.view<OnView>(ON_VIEW);
    const find = findTags(client);
    createEffect(
        () => props.character,
        (character) => void client.send('tags.show', { of: { character } }),
    );
    const shown = () => {
        const on = view();
        return on?.of === props.character ? on.tags : [];
    };
    return (
        <TagsField
            tags={shown()}
            search={(term) => find(term, true)}
            add={(name) => done(client.send('tags.assign', { character: props.character, name }))}
            remove={(id) => done(client.send('tags.unassign', { character: props.character, id }))}
            setUse={(id, isPublic) =>
                done(client.send('tags.use', { character: props.character, id, public: isPublic }))
            }
        />
    );
}

/** The tags of a character that isn't saved yet, which its draft holds: `uses` says where one isn't used as usual. */
export function DraftTags(props: {
    ids: readonly string[];
    set: (ids: string[]) => void;
    uses: Readonly<Record<string, boolean>>;
    setUses: (uses: Record<string, boolean>) => void;
}): View {
    const { client } = useTab();
    const view = client.view<OnView>(ON_VIEW);
    const find = findTags(client);
    createEffect(
        () => [...props.ids],
        (ids) => void client.send('tags.show', { of: { ids } }),
    );
    const shown = (): readonly Assigned[] => {
        const on = view();
        if (on == null || on.of !== null) return [];
        return on.tags.flatMap(({ tag }) => {
            if (!props.ids.includes(tag.id)) return [];
            const switched = props.uses[tag.id];
            return [{ tag, use: { public: switched ?? !tag.personal, switched: switched !== undefined } }];
        });
    };
    const withoutUse = (id: string) => Object.fromEntries(Object.entries(props.uses).filter(([each]) => each !== id));
    return (
        <TagsField
            tags={shown()}
            search={(term) => find(term, true)}
            add={async (name) => {
                const { id } = (await done(client.send('tags.named', { name }))) as Made;
                if (!props.ids.includes(id)) props.set([...props.ids, id]);
            }}
            remove={async (id) => {
                props.set(props.ids.filter((each) => each !== id));
                props.setUses(withoutUse(id));
            }}
            setUse={(id, isPublic) => {
                const usual = shown().find(({ tag }) => tag.id === id)?.tag.personal === !isPublic;
                props.setUses(usual ? withoutUse(id) : { ...props.uses, [id]: isPublic });
            }}
        />
    );
}

/** A field that finds a tag, or makes one from what is typed, and hands its id to `choose`. */
export function FindTag(props: { choose: (id: string) => Promise<unknown> }): View {
    const { client } = useTab();
    const find = findTags(client);
    const search = async (term: string): Promise<PickerOption[]> => (await find(term)).map(optionOf);
    const choose = async (name: string) => props.choose(((await done(client.send('tags.named', { name }))) as Made).id);
    return (
        <Picker
            label={text`Add a tag`}
            options={{ search }}
            value={null}
            placeholder={text`Search or create tags`}
            onChange={choose}
            onTyped={choose}
        />
    );
}
