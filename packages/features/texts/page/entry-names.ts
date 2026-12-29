import type { Range } from '@pterror/interact-text/viewer';
import type { NamedEntry } from '@st/protocol/voice';
import { inlineName } from '@st/page/name';
import { NAME_IN_MESSAGE_CLASS } from '@st/protocol/name-styles';

/** On the element of an entry's name in a text: its entry is in `data-thing`, the entry's book in `data-world`. */
export const ENTRY_NAME = NAME_IN_MESSAGE_CLASS;

/** The entry names in a text, drawn as names. */
export const entryNames = (text: string, entries: readonly NamedEntry[]): Range[] =>
    entries.flatMap(({ from, to, entry, world, picture }) => {
        if (from < 0 || to > text.length || from >= to) return [];
        const [box, name] = inlineName(entry, picture);
        const attributes = { ...box.attributes, 'data-world': world, tabindex: '0', role: 'link' };
        return [
            { from, to, class: `${box.class} ${ENTRY_NAME}`, attributes },
            { from, to, ...name },
        ];
    });
