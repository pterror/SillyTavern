import { focusCounterpart, splitSelectorList } from './focus-selector.ts';

// What a stylesheet shows under the pointer, it shows at keyboard focus too: each rule for `:hover` that has none for
// focus gets one for `:focus-visible`, with the same declarations.

type Wrapper = { type: 'media' | 'supports' | 'container' | 'style'; condition: string };
type Hover = { selector: string; base: string; rule: CSSStyleRule; wrappers: Wrapper[] };

const PLACEHOLDER = ':__PLACEHOLDER__';
const signature = (wrappers: readonly Wrapper[]) => wrappers.map((w) => `${w.type}:${w.condition}`).join(';');

function addFocusRules(sheet: CSSStyleSheet, target: CSSStyleSheet): void {
    const hovers: Hover[] = [];
    const focused = new Set<string>();

    const read = (rules: CSSRuleList, wrappers: Wrapper[]): void => {
        for (const rule of rules) {
            if (rule instanceof CSSImportRule) {
                // Reading a sheet of another origin throws.
                try {
                    const media = rule.media.mediaText;
                    const inner: Wrapper[] = media === '' ? [] : [{ type: 'media', condition: media }];
                    if (rule.styleSheet !== null) read(rule.styleSheet.cssRules, [...wrappers, ...inner]);
                } catch {
                    continue;
                }
            } else if (rule instanceof CSSStyleRule) {
                const underHover = wrappers.some((w) => w.type === 'style' && w.condition.includes(':hover'));
                for (const selector of splitSelectorList(rule.selectorText)) {
                    const isHover = selector.includes(':hover');
                    const isFocus = selector.includes(':focus');
                    // A rule naming both, or nested in a hover rule, is specific enough to be left alone.
                    if (isHover && (isFocus || underHover)) continue;
                    if (isHover) {
                        const base = selector.replace(/:hover/g, PLACEHOLDER).trim();
                        hovers.push({ selector, base, rule, wrappers });
                    } else if (isFocus) {
                        const base = selector.replace(/:focus(-within|-visible)?/g, PLACEHOLDER).trim();
                        focused.add(`${base}|${signature(wrappers)}`);
                    }
                }
                if (rule.cssRules.length > 0)
                    read(rule.cssRules, [...wrappers, { type: 'style', condition: rule.selectorText }]);
            } else if (rule instanceof CSSMediaRule) {
                read(rule.cssRules, [...wrappers, { type: 'media', condition: rule.conditionText }]);
            } else if (rule instanceof CSSSupportsRule) {
                read(rule.cssRules, [...wrappers, { type: 'supports', condition: rule.conditionText }]);
            } else if (rule instanceof CSSContainerRule) {
                read(rule.cssRules, [...wrappers, { type: 'container', condition: rule.conditionText }]);
            }
        }
    };
    read(sheet.cssRules, []);

    const copies = new Map<CSSStyleRule, { wrappers: Wrapper[]; selectors: string[] }>();
    for (const { selector, base, rule, wrappers } of hovers) {
        if (focused.has(`${base}|${signature(wrappers)}`)) continue;
        const counterpart = focusCounterpart(selector);
        if (counterpart === null || counterpart.includes('::')) continue;
        const copy = copies.get(rule) ?? { wrappers, selectors: [] };
        copy.selectors.push(counterpart);
        copies.set(rule, copy);
    }
    for (const [rule, { wrappers, selectors }] of copies) {
        const css = wrappers.reduceRight(
            (inner, w) =>
                w.type === 'style' ? `${w.condition} { ${inner} }` : `@${w.type} ${w.condition} { ${inner} }`,
            `${selectors.join(', ')} { ${rule.style.cssText} }`,
        );
        try {
            target.insertRule(css, target.cssRules.length);
        } catch (error) {
            console.warn('A focus rule was not added:', css, error);
        }
    }
}

/** Gives the document's stylesheets, and each one linked later, their focus rules. */
export function followFocusStyles(document: Document): void {
    const style = document.createElement('style');
    style.id = 'dynamic-styles';
    document.head.append(style);
    const made = style.sheet!;
    const add = (sheet: CSSStyleSheet | null) => {
        if (sheet === null || sheet === made) return;
        try {
            addFocusRules(sheet, made);
        } catch (error) {
            console.warn('A stylesheet got no focus rules:', error);
        }
    };
    for (const sheet of document.styleSheets) add(sheet);
    new MutationObserver((mutations) => {
        for (const mutation of mutations)
            for (const node of mutation.addedNodes)
                if (node instanceof HTMLLinkElement && node.rel === 'stylesheet')
                    node.addEventListener('load', () => {
                        add(node.sheet);
                    });
    }).observe(document.head, { childList: true, subtree: true });
}
