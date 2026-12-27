// A selector's counterpart for keyboard focus: every `:hover` that isn't negated becomes `:focus-visible`.

const TRANSPARENT = new Set(['is', 'where', 'has', 'not']);

/** The index of the `)` that closes the `(` at `from`, or -1. */
function closingParen(text: string, from: number): number {
    let depth = 0;
    for (let i = from; i < text.length; i++) {
        const c = text[i];
        if (c === '\\') {
            i++;
            continue;
        }
        if (c === '"' || c === "'") {
            const end = text.indexOf(c, i + 1);
            if (end < 0) return -1;
            i = end;
            continue;
        }
        if (c === '(') depth++;
        else if (c === ')' && --depth === 0) return i;
    }
    return -1;
}

/** The selectors of a selector list, split at its top-level commas. */
export function splitSelectorList(text: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let bracket = 0;
    let start = 0;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '\\') {
            i++;
            continue;
        }
        if (c === '"' || c === "'") {
            const end = text.indexOf(c, i + 1);
            i = end < 0 ? text.length : end;
            continue;
        }
        if (c === '(') depth++;
        else if (c === ')') depth--;
        else if (c === '[') bracket++;
        else if (c === ']') bracket--;
        else if (c === ',' && depth === 0 && bracket === 0) {
            parts.push(text.slice(start, i).trim());
            start = i + 1;
        }
    }
    parts.push(text.slice(start).trim());
    return parts.filter((part) => part !== '');
}

type Rewritten = { text: string; positive: number };

/** `positive`: how many `:hover` outside a negation were replaced. Null: the selector can't be rewritten. */
function rewrite(selector: string, negated: boolean): Rewritten | null {
    let out = '';
    let positive = 0;
    for (let i = 0; i < selector.length; i++) {
        const c = selector[i]!;
        if (c === '\\') {
            out += selector.slice(i, i + 2);
            i++;
            continue;
        }
        if (c === '"' || c === "'") {
            const end = selector.indexOf(c, i + 1);
            if (end < 0) return null;
            out += selector.slice(i, end + 1);
            i = end;
            continue;
        }
        if (c === '[') {
            const end = selector.indexOf(']', i);
            if (end < 0) return null;
            out += selector.slice(i, end + 1);
            i = end;
            continue;
        }
        if (c !== ':') {
            out += c;
            continue;
        }
        if (selector[i + 1] === ':') {
            out += '::';
            i++;
            continue;
        }
        const name = /^[\w-]+/.exec(selector.slice(i + 1))?.[0] ?? '';
        const after = i + 1 + name.length;
        const lower = name.toLowerCase();
        if (selector[after] !== '(') {
            if (lower === 'hover') {
                out += ':focus-visible';
                if (!negated) positive++;
            } else {
                out += `:${name}`;
            }
            i = after - 1;
            continue;
        }
        const end = closingParen(selector, after);
        if (end < 0) return null;
        const inner = selector.slice(after + 1, end);
        if (!/:hover(?![\w-])/i.test(inner)) {
            out += selector.slice(i, end + 1);
        } else if (TRANSPARENT.has(lower)) {
            const parts: Rewritten[] = [];
            for (const part of splitSelectorList(inner)) {
                const rewritten = rewrite(part, lower === 'not' ? !negated : negated);
                if (rewritten === null) return null;
                parts.push(rewritten);
            }
            out += `:${name}(${parts.map((part) => part.text).join(', ')})`;
            positive += parts.reduce((sum, part) => sum + part.positive, 0);
        } else {
            return null;
        }
        i = end;
    }
    return { text: out, positive };
}

/** Null where there is none: no `:hover` outside a negation, or a form that can't be rewritten. */
export function focusCounterpart(selector: string): string | null {
    const result = rewrite(selector, false);
    return result === null || result.positive === 0 ? null : result.text;
}
