import * as v from 'valibot';
import type { ActionSchemas } from '@st/protocol';
import type { NameStyles, Named } from '@st/protocol/name-styles';

export const VIEW = 'activations.panel';
export const PREVIEW_VIEW = 'activations.preview';

// Exact targets resolved by the server; null means the recorded entry is unavailable.
export type Opener = { book: string; entry: string } | null;

export type Where = { message: string; spans: [number, number][] } | { field: string } | { inject: string };

// `thing: null` for labels with no record to style by (a removed entry, a card's embedded book).
export type Label = Named | { thing: null; text: string };

export type PanelEntry = {
    label: Label;
    world: Label;
    start: string;
    open: Opener;
    reason: 'key' | 'always' | 'sticky' | 'decorator';
    keys: { key: string; where: Where[] }[];
    via: number[];
};

export type Cut = { label: Label; world: Label; start: string; open: Opener; reason: 'budget' | 'chance' | 'group' };

export type PanelView = { message: string | null; entries: PanelEntry[]; cut: Cut[]; nameStyles: NameStyles };

export const actions = {
    'activations.open': v.object({ message: v.pipe(v.string(), v.minLength(1)) }),
    'activations.close': v.object({}),
    'activations.preview': v.object({ message: v.pipe(v.string(), v.minLength(1)) }),
} satisfies ActionSchemas;
