import { createMemo, mapArray } from 'solid-js';
import type { TagChip } from '@st/page/tags';
import { rowId } from '../protocol.ts';
import type { CharacterRow, Filters, FolderRow, ListTag, ListView, Picture, RowTag } from '../protocol.ts';
import type { Row } from './types.ts';

const NO_PICTURE = 'img/ai4.png';

/** `isAnimated`: as the setting for animated thumbnails has it. */
export const imageOf = ({ url, still }: Picture, isAnimated: boolean): string =>
    (isAnimated ? url : (still ?? url)) ?? NO_PICTURE;

export const chipOf = ({ id, name, thing }: ListTag, more: Partial<TagChip> = {}): TagChip => ({
    id,
    name,
    thing,
    className: '',
    title: '',
    icon: '',
    removable: false,
    inactive: false,
    actionable: false,
    ...more,
});

/** Rows as they are drawn, folders first. Each reads what it shows by itself, so that one that changes is one redrawn. */
export function createRows(options: {
    view: () => ListView | undefined;
    filters: () => Filters | undefined;
    isAnimated: () => boolean;
}): () => readonly Row[] {
    const { view, filters, isAnimated } = options;
    const first = () => ((view()?.page ?? 1) - 1) * (view()?.size ?? 0);
    const folderCount = () => view()?.folders.length ?? 0;
    const inFilters = createMemo(() => {
        const { include = [], exclude = [] } = filters()?.tags ?? {};
        return new Set([...include, ...exclude]);
    });
    const shownTags = createMemo(() => new Map((view()?.tags ?? []).map((tag): [string, RowTag] => [tag.thing, tag])));
    const tagsOf = (row: CharacterRow): TagChip[] =>
        row.tags
            .flatMap((thing) => shownTags().get(thing) ?? [])
            .map((tag) => ({
                ...chipOf(tag),
                get mandatory() {
                    return tag.folder || inFilters().has(tag.id);
                },
            }));
    const character = (row: CharacterRow, index: () => number): Row => {
        const tags = createMemo(() => tagsOf(row));
        return {
            id: rowId('character', row.id),
            entity: row.id,
            type: 'character',
            thing: row.id,
            count: '',
            open: false,
            collage: [],
            get name() {
                return row.name;
            },
            get damaged() {
                return row.damaged;
            },
            get image() {
                return imageOf(row.picture, isAnimated());
            },
            get favorite() {
                return row.favorite;
            },
            get description() {
                return row.description;
            },
            get auxiliary() {
                return view()?.auxiliary === 'creator' ? row.creator : row.version;
            },
            get file() {
                return row.file;
            },
            get position() {
                return first() + folderCount() + index();
            },
            get tags() {
                return tags();
            },
        };
    };
    const folder = (row: () => FolderRow, index: () => number): Row => ({
        id: rowId('folder', row().id),
        entity: row().id,
        type: 'folder',
        damaged: false,
        image: '',
        favorite: false,
        description: '',
        auxiliary: '',
        file: '',
        tags: [],
        get name() {
            return row().name;
        },
        get thing() {
            return row().thing;
        },
        get position() {
            return first() + index();
        },
        get count() {
            return row().count;
        },
        get open() {
            return row().open;
        },
        get collage() {
            return row().pictures.map((picture) => imageOf(picture, isAnimated()));
        },
    });
    const folders = mapArray(() => view()?.folders, folder, { keyed: (row) => row.id });
    const characters = mapArray(() => view()?.rows, character);
    return () => [...folders(), ...characters()];
}
