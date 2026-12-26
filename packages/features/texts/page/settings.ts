import type { DialectOptions } from './dialect.ts';
import { withNames } from './names.ts';
import type { Names } from './names.ts';

/** The settings that say how messages are read, and what helps in writing them. */
export type TextSettingValues = {
    encode_tags: boolean;
    markdown_escape_strings: string;
    'reasoning/prefix': string;
    'reasoning/suffix': string;
    editor_toolbar: unknown;
    enable_md_hotkeys: boolean;
};

/** The settings as they count where the texts are. Tracks each it is asked for. */
export type SettingOf = <Name extends keyof TextSettingValues>(name: Name) => TextSettingValues[Name];

/** How texts are shown where they are. */
export type Showing = {
    /** Whether media from other sites loads with these avatars present. */
    readonly mediaAllowed: (present: readonly string[]) => boolean;
    readonly autoplay: () => boolean;
    /** Whether what is added to a text being written fades in. */
    readonly fadesIn: () => boolean;
};

/** The dialect of messages. `names`: for the names in the settings themselves. */
export const messageDialect = (settingOf: SettingOf, names: Names): DialectOptions => ({
    dialogueQuotes: true,
    encodeTags: settingOf('encode_tags'),
    escapeLines: withNames(settingOf('markdown_escape_strings'), names)
        .split(',')
        .filter((line) => line !== ''),
    reasoningMarkers: [settingOf('reasoning/prefix'), settingOf('reasoning/suffix')],
});
