import type { Thumbnail } from './index.ts';

/** Who a name stands for: `about` as the user reads it, null `picture` where there is none to show. */
export type PersonAbout = { name: string; picture: Thumbnail | null; about: string };

/**
 * What `{{user}}`, `{{char}}` and `{{group}}` stand for in a text. `values`: by macro as written; null where only
 * sending says. `about`: whom they mean; several people where the name is everyone's there. `pictures`: of the one person
 * `user` and `char` mean.
 */
export type NameValues = {
    values: Record<string, string | null>;
    about?: {
        user?: string;
        char?: string | PersonAbout[];
        group?: PersonAbout[];
        pictures?: { user?: Thumbnail | null; char?: Thumbnail | null };
    };
};

/**
 * Where a text is and by whom, which its names depend on: at a message of a history (`at` left out: where the tab is),
 * or on the card of a character. `speaker`: whom `{{char}}` means; `persona` or `user`: whom `{{user}}` means; null:
 * whoever it is there.
 */
export type NameScope = {
    history?: string;
    at?: string;
    character?: string;
    speaker: string | null;
    persona: string | null;
    user: string | null;
};

/** The name of a lorebook entry from `from` to `to` in a text. */
export type NamedEntry = { from: number; to: number; entry: string; world: string; picture: string | null };

/**
 * Words from `from` to `to` in a message that set off lorebook entries for `reply`. `entries`: which of those the reply
 * used, by their place among them. `isLatest`: whether it is the latest reply of the line.
 */
export type TriggerWords = {
    readonly from: number;
    readonly to: number;
    readonly reply: string;
    readonly entries: readonly number[];
    readonly isLatest: boolean;
};

/**
 * How a text is drawn, where it differs from any other text.
 */
export type TextVoice = {
    /**
     * `message`: with quoted speech and the user's settings for messages. `reasoning`: so too, its names left as
     * written. `notes`: with HTML. `literal`: its HTML as text; links and images are drawn.
     */
    reads: 'message' | 'reasoning' | 'notes' | 'literal';
    /** Texts with the same place share the styles in them (`<style>`); left out: its styles are for itself. */
    place?: string | undefined;
    /** Image files of the characters there, whose preferences say whether what other sites hold loads. */
    present?: readonly string[] | undefined;
    /** What other sites hold loads, whatever the preferences say. Otherwise the user can ask for each. */
    outside?: boolean | undefined;
    /** What is added to the text is being written now. */
    streamed?: boolean | undefined;
    /** The parts `[from, to)` a model wrote, whose names stay as written; null: to the end, however long it grows. */
    generated?: readonly (readonly [number, number | null])[] | undefined;
    names?: NameValues | null | undefined;
    /** For names typed that `names` lacks. */
    scope?: NameScope | undefined;
    entries?: readonly NamedEntry[] | undefined;
    /** Disjoint, in order. */
    triggers?: readonly TriggerWords[] | undefined;
};

declare const VOICE: unique symbol;

/** A `TextVoice`, which only the composition root's reader and editor read; the kit and app code pass it on. */
export type Voice = { readonly [VOICE]: true };

/** Marks `value` as a voice. `value` must not change afterwards. */
export const voice = (value: TextVoice): Voice => value as unknown as Voice;

export const voiceOf = (given: Voice): TextVoice => given as unknown as TextVoice;

/** Whether two JSON values hold the same; parts that are the same object cost nothing. */
export function sameValue(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a).filter((key) => Reflect.get(a, key) !== undefined);
    if (keys.length !== Object.keys(b).filter((key) => Reflect.get(b, key) !== undefined).length) return false;
    return keys.every((key) => sameValue(Reflect.get(a, key), Reflect.get(b, key)));
}
