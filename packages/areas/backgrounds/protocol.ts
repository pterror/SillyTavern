import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';

// Acts on the chat of the chat tab it acts on (`@st/tabs`): its images, and the background settings as that tab resolves them.
export const PAGE: PageSpec = { id: 'backgrounds', actsOnChat: true };

// The backgrounds settings as they resolve within the tab's level range.
export const VIEW = 'backgrounds';
// The background a tab shows: what it resolves across every level.
export const SHOWN_VIEW = 'backgrounds.shown';

export const FITTINGS = ['classic', 'cover', 'contain', 'stretch', 'center'] as const;
export const SORT_ORDERS = ['az', 'za', 'newest', 'oldest'] as const;
// The least width a thumbnail is laid out at, in CSS pixels; the page fits as many as its width holds.
export const TILE_SIZE = { min: 60, max: 480 } as const;

export type Fitting = (typeof FITTINGS)[number];
export type SortOrder = (typeof SORT_ORDERS)[number];

export type Background = {
    id: string;
    file: string;
    title: string;
    url: string;
    thumbnail: string;
    animated: boolean;
    color: string | null;
    folders: string[];
};

export type Folder = { id: string; name: string; cover: string | null };

export type Options = { fitting: Fitting; animatedThumbnails: boolean; sortOrder: SortOrder; tileSize: number | null };

export type BackgroundsView = {
    system: Background[];
    folders: Folder[];
    // The images the chat keeps; null with no chat open.
    chat: Background[] | null;
    // What the background setting names: a file of the backgrounds folder, or an image by its path.
    selected: string;
    // Whether the range's top level states it, so that it can be taken back there.
    selectedAtTop: boolean;
    options: Options;
};

export type ShownView = { url: string; fitting: Fitting; animatedThumbnails: boolean };

// Each held as the setting `background.<field>`.
export const OPTION_FIELDS = ['name', 'fitting', 'animatedThumbnails', 'sortOrder', 'tileSize'] as const;

const file = v.pipe(v.string(), v.minLength(1));
const name = v.pipe(v.string(), v.trim(), v.minLength(1));

export const actions = {
    'backgrounds.select': v.object({ file }),
    'backgrounds.upload': v.object({ chat: v.boolean() }),
    'backgrounds.rename': v.object({ file, name }),
    'backgrounds.delete': v.object({ file, chat: v.boolean(), deleteFile: v.boolean() }),
    'backgrounds.copyToSystem': v.object({ file, name }),
    'backgrounds.pickByTitle': v.object({ reply: v.string() }),
    // Takes back the statement of the field at the range's top level.
    'backgrounds.unset': v.object({ field: v.picklist(OPTION_FIELDS) }),
    'backgrounds.options': v.partial(
        v.object({
            fitting: v.picklist(FITTINGS),
            animatedThumbnails: v.boolean(),
            sortOrder: v.picklist(SORT_ORDERS),
            tileSize: v.pipe(v.number(), v.integer(), v.minValue(TILE_SIZE.min), v.maxValue(TILE_SIZE.max)),
        }),
    ),
    'backgrounds.folders.create': v.object({ name }),
    'backgrounds.folders.rename': v.object({ id: v.string(), name }),
    'backgrounds.folders.delete': v.object({ id: v.string() }),
    'backgrounds.folders.cover': v.object({ id: v.string(), file: v.string() }),
    'backgrounds.folders.add': v.object({ files: v.array(v.string()), folders: v.array(v.string()) }),
    'backgrounds.folders.remove': v.object({ files: v.array(v.string()), folder: v.string() }),
    'backgrounds.folders.set': v.object({ file: v.string(), folders: v.array(v.string()) }),
} satisfies ActionSchemas;

export const fileActions: ReadonlySet<keyof typeof actions> = new Set(['backgrounds.upload']);
