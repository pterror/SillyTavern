import * as v from 'valibot';
import type { ActionSchemas, PageSpec } from '@st/protocol';

// Acts on the target chat tab's chat (`@st/tabs`): its images, and background settings as resolved for that tab.
export const PAGE: PageSpec = { id: 'backgrounds', actsOnChat: true };

// Background settings resolved within the tab's level range.
export const VIEW = 'backgrounds';
// Background the tab displays, resolved across all levels.
export const SHOWN_VIEW = 'backgrounds.shown';

export const FITTINGS = ['classic', 'cover', 'contain', 'stretch', 'center'] as const;
export const SORT_ORDERS = ['az', 'za', 'newest', 'oldest'] as const;
// Thumbnail width bounds in CSS pixels; null `tileSize` fits as many columns as the page width allows.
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
    // Chat background images; null when no chat is open.
    chat: Background[] | null;
    // `background.name`: a file name in the backgrounds folder, or an image path (contains `/`).
    selected: string;
    // True when `range.to` sets `background.name`, so `backgrounds.unset` can clear it.
    selectedAtTop: boolean;
    options: Options;
};

export type ShownView = { url: string; fitting: Fitting; animatedThumbnails: boolean };

export const OPTION_FIELDS = ['name', 'fitting', 'animatedThumbnails', 'sortOrder', 'tileSize'] as const;
// The setting each option is stored as (settings.js).
export const OPTION_SETTINGS = {
    name: 'background/name',
    fitting: 'background/fitting',
    animatedThumbnails: 'background/animated_thumbnails',
    sortOrder: 'background/sort_order',
    tileSize: 'background/tile_size',
} as const satisfies Record<(typeof OPTION_FIELDS)[number], string>;

const file = v.pipe(v.string(), v.minLength(1));
const name = v.pipe(v.string(), v.trim(), v.minLength(1));

export const actions = {
    'backgrounds.select': v.object({ file }),
    'backgrounds.upload': v.object({ chat: v.boolean() }),
    'backgrounds.rename': v.object({ file, name }),
    'backgrounds.delete': v.object({ file, chat: v.boolean(), deleteFile: v.boolean() }),
    'backgrounds.copyToSystem': v.object({ file, name }),
    'backgrounds.pickByTitle': v.object({ reply: v.string() }),
    // Clears `field` at the top level of the tab's range.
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
