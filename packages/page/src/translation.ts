import { createSignal } from 'solid-js';
import { isText, textString } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';

/** What each English text or key is in a language. */
export type Words = Readonly<Record<string, string>>;

export type Language = { readonly lang: string; readonly display: string };

export type Translation = {
    /** The user's language, a lower-case BCP 47 tag: dates and numbers are in it even where the texts are English. */
    readonly language: string;
    /** What the user chose; null: the browser's. */
    readonly chosen: string | null;
    /** From the next load on. */
    choose(lang: string | null): void;
    /** Resolves once `translate` knows the language's words. Until then, and where they can't be got, it knows none. */
    readonly ready: Promise<void>;
    translate(key: string): string | undefined;
    /** `key`: what the string is found by, if not itself. */
    t(text: string | Text, key?: string | null): string;
    /** Those there are words for. */
    languages(): readonly Language[];
    wordsOf(lang: string): Promise<Words>;
};

const KEY = 'language';

const json = async (path: string): Promise<unknown> => {
    const response = await fetch(path);
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    return response.json();
};

function chosenLanguage(): string | null {
    try {
        return localStorage.getItem(KEY);
    } catch {
        return null;
    }
}

export function openTranslation(): Translation {
    const chosen = chosenLanguage();
    const language = (chosen ?? navigator.language).toLowerCase();
    const [words, setWords] = createSignal<Words>({});
    let languages: readonly Language[] = [];
    const wordsOf = async (lang: string) =>
        languages.some((each) => each.lang === lang) ? ((await json(`/locales/${lang}.json`)) as Words) : {};
    const load = async () => {
        languages = (await json('/locales/lang.json')) as Language[];
        const got = await wordsOf(language);
        setWords(() => got);
    };
    const translate = (key: string) => {
        const word = words()[key];
        // Left out in the file.
        return word === '' ? undefined : word;
    };
    return {
        language,
        chosen,
        choose(lang) {
            if (lang === null) localStorage.removeItem(KEY);
            else localStorage.setItem(KEY, lang);
        },
        ready: load().catch((error: unknown) => {
            console.error(`The words of ${language} could not be loaded:`, error);
        }),
        translate,
        t: (given, key) => (isText(given) ? textString(given, { translate }) : (translate(key ?? given) ?? given)),
        languages: () => languages,
        wordsOf,
    };
}
