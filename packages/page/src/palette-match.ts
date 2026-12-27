// Which of the palette's commands a typed text finds: by label, or by alias. One pass over the commands per text.

/** A command as it is sought: its label and aliases in lower case, made once when the palette opens */
export type Sought = {
    readonly id: string;
    readonly label: string;
    /** In lower case */
    readonly aliases: readonly string[];
    /** As written, to show; same order as `aliases` */
    readonly shown: readonly string[];
};

export function soughtOf(command: { id: string; label: string; aliases?: readonly string[] }): Sought {
    const shown = command.aliases ?? [];
    return {
        id: command.id,
        label: command.label.toLocaleLowerCase(),
        aliases: shown.map((alias) => alias.toLocaleLowerCase()),
        shown,
    };
}

export type Found = {
    /** Those whose label has every word, in `list`'s order, then those found by an alias, in `list`'s order */
    readonly ids: readonly string[];
    /** For each found by an alias, the alias, as written */
    readonly by: ReadonlyMap<string, string>;
};

/**
 * The commands `typed` finds. A command is found if each word of `typed` is in its label or in one of its aliases,
 * ignoring case; by an alias if a word isn't in the label, and then the first alias with that word is the one named.
 */
export function find(list: readonly Sought[], typed: string): Found {
    const words = typed.toLocaleLowerCase().split(/\s+/u).filter(Boolean);
    const byLabel: string[] = [];
    const byAlias: string[] = [];
    const by = new Map<string, string>();
    for (const sought of list) {
        let alias = -1;
        let found = true;
        for (const word of words) {
            if (sought.label.includes(word)) continue;
            const at = sought.aliases.findIndex((each) => each.includes(word));
            if (at === -1) {
                found = false;
                break;
            }
            if (alias === -1) alias = at;
        }
        if (!found) continue;
        if (alias === -1) byLabel.push(sought.id);
        else {
            byAlias.push(sought.id);
            by.set(sought.id, sought.shown[alias]!);
        }
    }
    return { ids: byAlias.length === 0 ? byLabel : [...byLabel, ...byAlias], by };
}
