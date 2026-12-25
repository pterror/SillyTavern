import type { Data } from '@st/protocol/text';
import type { WaitingFile } from '../protocol.ts';

type Extra = Record<string, unknown>;

/** Something attached, as a message's `extra` has it: an entry of `extra.media` or `extra.files`. */
export type Attached = WaitingFile;

const MEDIA = ['image', 'video', 'audio'] as const;
type Kind = (typeof MEDIA)[number];

export type Shown = { readonly kind: Kind | 'file'; readonly url: string; readonly name: Data };

const entriesOf = (extra: Extra, list: Attached['list']): Attached['entry'][] => {
    const entries = extra[list];
    return Array.isArray(entries) ? entries.filter((entry) => typeof entry?.url === 'string') : [];
};

export const attachedTo = (extra: Extra): Attached[] =>
    (['media', 'files'] as const).flatMap((list) => entriesOf(extra, list).map((entry) => ({ list, entry })));

export function shownOf({ list, entry }: Attached): Shown {
    const { url } = entry;
    const names = [entry['name'], entry['title']].filter((each) => typeof each === 'string' && each !== '');
    // Media without a type is from when there were only pictures.
    const kind = list === 'files' ? 'file' : (MEDIA.find((each) => each === entry['type']) ?? 'image');
    return { kind, url, name: String(names[0] ?? url.split('/').at(-1)) as Data };
}

/**
 * Whether drawing it asks no other site: it is a path on this server, or holds the media itself. A browser reads `\` as
 * `/` and skips control characters, so an address with either isn't taken for a path.
 */
export const isOurs = (url: string): boolean =>
    /^data:(image|video|audio)\//i.test(url) || !/^\s*([a-z][a-z\d+.-]*:|\/\/)|[\\\p{Cc}]/iu.test(url);

/** Whether it is safe as a link: a message from elsewhere can hold any address, `javascript:` ones too. */
export const canOpen = (url: string): boolean => isOurs(url) || /^https?:\/\//i.test(url);

const SITE = /^(?:https?:)?\/\/([^/?#\s]+)/i;

/** The site that shows it if it is a picture, video or sound of another's, else null. */
export function siteOf(attached: Attached): string | null {
    const { kind, url } = shownOf(attached);
    return kind === 'file' || isOurs(url) || !canOpen(url) ? null : (SITE.exec(url)?.[1] ?? url);
}

// In markdown or HTML; code that only shows such an address counts too.
const OUTSIDE_IN_TEXT =
    /!\[[^\]]*\]\(\s*<?(?:https?:)?\/\/|<(?:img|video|audio|source)\b[^>]*=\s*["']?(?:https?:)?\/\//i;

/** Whether pictures, videos or sounds of other sites are in a message. */
export const hasOutside = ({ text, extra }: { text: string; extra: Extra }): boolean =>
    OUTSIDE_IN_TEXT.test(text) || attachedTo(extra).some((attached) => siteOf(attached) !== null);

/** What a message's `extra` gets for these to be all that is attached to it; null takes a key away. */
export function extraOf(attached: readonly Attached[]): Extra {
    const of = (list: Attached['list']) => attached.filter((each) => each.list === list).map(({ entry }) => entry);
    const [media, files] = [of('media'), of('files')];
    return {
        media: media.length > 0 ? media : null,
        // The prompt has only the picture this names, or all of them, by a setting.
        media_index: media.length > 0 ? media.length - 1 : null,
        inline_image: media.length > 0 ? true : null,
        files: files.length > 0 ? files : null,
    };
}

/** `extraOf` for a message that isn't stored yet. */
export const newExtraOf = (attached: readonly Attached[]): Extra =>
    Object.fromEntries(Object.entries(extraOf(attached)).filter(([, value]) => value !== null));
