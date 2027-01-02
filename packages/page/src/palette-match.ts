// Which of the palette's commands a typed text finds: by label, or by alias. One pass over the commands per text.

/** A command as it is sought: its label and aliases in lower case, made once when the palette opens */
export type Sought = {
    readonly id: string;
    readonly label: string;
    /** In lower case */
    readonly aliases: readonly string[];
    /** As written, to show; same order as `aliases` */
    readonly shown: readonly string[];
    /** `PaletteCommand.typeWords`, in lower case */
    readonly typeWords: readonly string[];
    readonly foundOnlyByTypeWord: boolean;
};

export function soughtOf(command: {
    id: string;
    label: string;
    aliases?: readonly string[];
    typeWords?: readonly string[];
    foundOnlyByTypeWord?: boolean;
}): Sought {
    const shown = command.aliases ?? [];
    return {
        id: command.id,
        label: command.label.toLocaleLowerCase(),
        aliases: shown.map((alias) => alias.toLocaleLowerCase()),
        shown,
        typeWords: (command.typeWords ?? []).map((word) => word.toLocaleLowerCase()),
        foundOnlyByTypeWord: command.foundOnlyByTypeWord === true,
    };
}

export type Found = {
    /**
     * Those whose label is what was typed, then those with a word of the label beginning with each word typed, then those with each somewhere in the label, then
     * those found by an alias; each in `list`'s order
     */
    readonly ids: readonly string[];
    /** For each found by an alias, the alias, as written */
    readonly by: ReadonlyMap<string, string>;
};

const LETTER = /[\p{L}\p{N}]/u;
/** Whether a word of `label` begins with `word`, which is in it first at `place` */
function beginsWord(label: string, word: string, place: number): boolean {
    for (let at = place; at !== -1; at = label.indexOf(word, at + 1))
        if (at === 0 || !LETTER.test(label[at - 1]!)) return true;
    return false;
}

/**
 * The commands `typed` finds. A command is found if each word of `typed` is in its label or in one of its aliases,
 * ignoring case; by an alias if a word isn't in the label, and then the first alias with that word is the one named.
 * One of its type words counts as the beginning of a word of the label, so "new tab" finds the command New Tab before
 * an open tab called that.
 */
export function find(list: readonly Sought[], typed: string): Found {
    const words = typed.toLocaleLowerCase().split(/\s+/u).filter(Boolean);
    const whole = words.join(' ');
    const exact: string[] = [];
    const byStart: string[] = [];
    const byLabel: string[] = [];
    const byAlias: string[] = [];
    const by = new Map<string, string>();
    for (const sought of list) {
        let alias = -1;
        let found = true;
        let isAtStart = true;
        let hasTypeWord = false;
        for (const word of words) {
            if (sought.typeWords.includes(word)) {
                hasTypeWord = true;
                continue;
            }
            const place = sought.label.indexOf(word);
            if (place !== -1) {
                isAtStart &&= beginsWord(sought.label, word, place);
                continue;
            }
            const at = sought.aliases.findIndex((each) => each.includes(word));
            if (at === -1) {
                found = false;
                break;
            }
            if (alias === -1) alias = at;
        }
        if (!found || (sought.foundOnlyByTypeWord && !hasTypeWord)) continue;
        if (sought.label === whole && !hasTypeWord) exact.push(sought.id);
        else if (alias === -1) (isAtStart ? byStart : byLabel).push(sought.id);
        else {
            byAlias.push(sought.id);
            by.set(sought.id, sought.shown[alias]!);
        }
    }
    return { ids: [...exact, ...byStart, ...byLabel, ...byAlias], by };
}
