import { isText } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { useTextString } from './text.tsx';

/** Whether `query` (trimmed, ignoring case) is in the texts as the locale words them; empty matches everything. */
export function useTextMatch(): (query: string, ...texts: readonly (Text | Data)[]) => boolean {
    const string = useTextString();
    return (query, ...texts) => {
        const needle = query.trim().toLowerCase();
        if (needle === '') return true;
        return texts
            .map((each) => (isText(each) ? string(each) : each))
            .join(' ')
            .toLowerCase()
            .includes(needle);
    };
}
