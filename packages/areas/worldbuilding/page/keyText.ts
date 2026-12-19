// Whether `key` is a /…/flags regex, as the engine parses keys (`parseRegexFromString`).
export const isPattern = (key: string): boolean => {
    const match = /^\/([\w\W]+?)\/([gimsuy]*)$/.exec(key);
    if (!match || /(^|[^\\])\//.test(match[1] ?? '')) return false;
    try {
        new RegExp((match[1] ?? '').replace('\\/', '/'), match[2]);
        return true;
    } catch {
        return false;
    }
};

const CLOSED = /^\/[\w\W]*[^\\]\/[gimsuy]*$/;

// Splits on commas and newlines; trims, drops empties and duplicates. Commas inside a regex don't split; a word starting
// with a slash that isn't a regex splits at commas as usual.
export function splitKeys(text: string): string[] {
    const keys: string[] = [];
    for (const line of text.split(/\r?\n/)) {
        let word = '';
        let inPattern = false;
        const end = () => {
            const key = word.trim();
            word = '';
            inPattern = false;
            if (key !== '') keys.push(key);
        };
        for (const char of line) {
            if (char === ',' && !inPattern) {
                end();
                continue;
            }
            word += char;
            const trimmed = word.trimStart();
            inPattern = trimmed.startsWith('/') && !CLOSED.test(trimmed);
        }
        end();
    }
    return [...new Set(keys)].flatMap((key) => (isPattern(key) || !key.startsWith('/') ? [key] : splitUnclosed(key)));
}

// An unclosed regex is treated as plain comma-separated words.
function splitUnclosed(word: string): string[] {
    return word
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part !== '');
}
