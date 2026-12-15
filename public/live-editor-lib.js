import { css } from '@codemirror/lang-css';
import { bracketMatching, HighlightStyle, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';

export * as state from '@codemirror/state';
export * as view from '@codemirror/view';
export * as commands from '@codemirror/commands';
export * as search from '@codemirror/search';
export * as autocomplete from '@codemirror/autocomplete';
export { syntaxTree } from '@codemirror/language';
export { walk } from '@pterror/interact-editor/walk';
export { textEditor } from '@pterror/interact-editor/text-editor';
export { lookChanged, lookDecorations } from '@pterror/interact-editor/decorations';
export { overlays } from '@pterror/interact-editor/overlays';
export { grammarLanguage } from '@pterror/interact-editor/grammar-language';
export { keyHints } from '@pterror/interact-editor/key-hints';
export { suggestions } from '@pterror/interact-editor/suggestions';
export { drawButtons, showState } from '@pterror/interact-editor/tool-buttons';
export { keyboardInset } from '@pterror/interact-editor/keyboard-inset';
export * as markdownFormat from '@pterror/interact-markdown/format';
export { markdownPaste } from '@pterror/interact-markdown/paste';
export { modifierHeld } from '@pterror/interact-keybinds/modifier-held';
export { formatKey } from '@pterror/interact-keybinds/format-key';
export { formatSteps } from '@pterror/interact-keybinds/format-steps';
export { isMac } from '@pterror/interact-keybinds/modifiers';
export { byPlatform } from '@pterror/interact-keybinds/platform';
export { overtype } from '@pterror/interact-markdown/overtype';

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
