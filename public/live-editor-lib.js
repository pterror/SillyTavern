import { css } from '@codemirror/lang-css';
import { bracketMatching, HighlightStyle, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';

export * as view from '@codemirror/view';
export * as commands from '@codemirror/commands';
export * as search from '@codemirror/search';
export * as autocomplete from '@codemirror/autocomplete';

export function cssEditorLanguage() {
    return [
        css(),
        bracketMatching(),
        indentOnInput(),
        syntaxHighlighting(HighlightStyle.define([
            { tag: [tags.className, tags.typeName, tags.keyword, tags.operatorKeyword], color: 'var(--SmartThemeQuoteColor)' },
            { tag: [tags.propertyName, tags.definition(tags.propertyName), tags.variableName, tags.literal, tags.atom], color: 'var(--SmartThemeUnderlineColor)' },
            { tag: tags.comment, color: 'var(--SmartThemeEmColor)', fontStyle: 'italic' },
        ])),
    ];
}
