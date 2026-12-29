import * as v from 'valibot';
import type { ActionSchemas } from '@st/protocol';
import type { NameStyles, Named } from '@st/protocol/name-styles';
import type { Data } from '@st/protocol/text';

export const VIEW = 'activations.panel';

// Exact targets resolved by the server; null means the recorded entry is unavailable.
export type Opener = { book: string; entry: string } | null;

export type Where = { message: string; spans: [number, number][] } | { field: string } | { inject: string };

// `thing: null` for labels with no record to style by (an entry or world that is gone).
export type Label = (Omit<Named, 'text'> & { text: Data }) | { thing: null; text: Data };

export type PanelEntry = {
    label: Label;
    world: Label;
    start: string;
    open: Opener;
    reason: 'key' | 'always' | 'sticky' | 'decorator';
    keys: { key: Data; where: Where[] }[];
    via: number[];
};

export type Cut = { label: Label; world: Label; start: string; open: Opener; reason: 'budget' | 'chance' | 'group' };

export type PanelView = { message: string | null; entries: PanelEntry[]; cut: Cut[]; nameStyles: NameStyles };

// Entries the messages last selected brought up: those used for them, and those a word in them set off.
export const BROUGHT_VIEW = 'activations.brought';
export type BroughtView = { entries: { label: Label; open: Opener }[]; nameStyles: NameStyles };

const messages = v.array(v.pipe(v.string(), v.minLength(1)));

export const actions = {
    // `replies`: the messages whose entries are looked through.
    'activations.select': v.object({ messages, replies: messages }),
    'activations.open': v.object({ message: v.pipe(v.string(), v.minLength(1)) }),
    'activations.close': v.object({}),
} satisfies ActionSchemas;

export const queries = {
    // Where the entries at the places `at` among those `message` used open: `NonNullable<Opener>[]`, each once, without
    // those that are gone.
    'activations.openers': v.object({
        message: v.pipe(v.string(), v.minLength(1)),
        at: v.pipe(v.array(v.pipe(v.number(), v.integer(), v.minValue(0))), v.maxLength(1000)),
    }),
};
