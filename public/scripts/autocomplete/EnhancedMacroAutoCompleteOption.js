/**
 * Enhanced macro autocomplete option for the new MacroRegistry-based system.
 * Reuses rendering macro help formatting for consistency and DRY.
 */

import { AutoCompleteOption } from './AutoCompleteOption.js';
import {
    formatMacroSignature,
    createAliasIndicator,
    renderMacroDetails,
} from '../macros/engine/MacroHelp.js';
import { ValidFlagSymbols } from '../macros/engine/MacroFlags.js';

/** @typedef {import('../macros/engine/MacroRegistry.js').MacroDefinition} MacroDefinition */

/**
 * Macro context passed from the parser to provide cursor position info.
 * @typedef {Object} MacroAutoCompleteContext
 * @property {string} fullText - The full macro text being typed (without {{ }}).
 * @property {number} cursorOffset - Cursor position within the macro text.
 * @property {string} paddingBefore - Padding before the macro identifier/flags.
 * @property {string} identifier - The macro identifier (name).
 * @property {number} identifierStart - Start position of the identifier within the macro text.
 * @property {string[]} flags - Array of flag symbols typed (e.g., ['!', '?']).
 * @property {string|null} currentFlag - The flag symbol cursor is currently on (last typed flag), or null.
 * @property {boolean} isInFlagsArea - Whether cursor is in the flags area (before identifier starts).
 * @property {string[]} args - Array of arguments typed so far.
 * @property {number} currentArgIndex - Index of the argument being typed (-1 if on identifier).
 * @property {boolean} isTypingSeparator - Whether cursor is on a partial separator (single ':').
 * @property {boolean} isTypingClosingBrace - Whether cursor is typing the first closing brace on a standalone macro.
 * @property {boolean} hasSpaceAfterIdentifier - Whether there's a space after the identifier (for space-separated args).
 * @property {boolean} hasSpaceArgContent - Whether there's actual content after the space (not just whitespace).
 * @property {number} separatorCount - Number of '::' separators found.
 * @property {boolean} [isInScopedContent] - Whether cursor is in scoped content (after }} but before closing tag).
 * @property {boolean} [isScopedContentOptional] - Whether the scoped content is optional (for display purposes).
 * @property {string} [scopedMacroName] - Name of the scoped macro if in scoped content.
 */

/**
 * @typedef {Object} EnhancedMacroAutoCompleteOptions
 * @property {boolean} [noBraces=false] - If true, display without {{ }} braces (for use as values, e.g., in {{if}} conditions).
 * @property {string} [paddingAfter=''] - Whitespace to add before closing }} (for matching opening whitespace style).
 * @property {boolean} [closeWithBraces=false] - If true, the completion will add }} to close the macro.
 * @property {string[]} [flags=[]] - The currently already written flags for this autocomplete.
 * @property {string} [currentFlag] - The current flag that is present, if any.
 * @property {string} [fullText] - The currently written full text.
 */

export class EnhancedMacroAutoCompleteOption extends AutoCompleteOption {
    /** @type {MacroDefinition} */
    #macro;

    /** @type {MacroAutoCompleteContext|null} */
    #context = null;

    /** @type {EnhancedMacroAutoCompleteOptions|null} */
    #options = null;

    /** @type {boolean} */
    #noBraces = false;

    /** @type {string} */
    #paddingAfter = '';

    /**
     * @param {MacroDefinition} macro - The macro definition from MacroRegistry.
     * @param {MacroAutoCompleteContext|EnhancedMacroAutoCompleteOptions|null} [contextOrOptions] - Context for argument hints, or options object.
     */
    constructor(macro, contextOrOptions = null) {
        super(macro.name, '{{');
        this.#macro = macro;

        if (contextOrOptions && typeof contextOrOptions === 'object') {
            if ('noBraces' in contextOrOptions || 'paddingAfter' in contextOrOptions || 'closeWithBraces' in contextOrOptions) {
                this.#options = /** @type {EnhancedMacroAutoCompleteOptions} */ (contextOrOptions);
                this.#noBraces = this.#options.noBraces ?? false;
                this.#paddingAfter = this.#options.paddingAfter ?? '';

                if (this.#options.closeWithBraces) {
                    this.valueProvider = () => `${macro.name}${this.#paddingAfter}}}`;
                    this.makeSelectable = true;
                }
            } else {
                this.#context = /** @type {MacroAutoCompleteContext} */ (contextOrOptions);
            }
        }

        this.nameOffset = this.#noBraces ? 0 : 2;

        if (!this.valueProvider) {
            const takesNoArgs = macro.minArgs === 0 && macro.maxArgs === 0 && macro.list === null;
            if (takesNoArgs) {
                this.valueProvider = () => `${macro.name}${this.#paddingAfter}}}`;
                this.makeSelectable = true; // Required when using valueProvider
            }
        }

        const fullText = this.#options?.fullText ?? this.#context?.fullText ?? '';
        if (macro.name === '//' && fullText.endsWith('/')) {
            this.replacementStartOffset = (this.replacementStartOffset ?? 0) - 1;
        }
    }

    /** @returns {MacroDefinition} */
    get macro() {
        return this.#macro;
    }

    /**
     * Renders the list item for the autocomplete dropdown.
     * Tight display: [icon] [signature] [description] [alias icon?] [source icon]
     * @returns {HTMLElement}
     */
    renderItem() {
        const li = document.createElement('li');
        li.classList.add('item', 'macro-ac-item');
        li.setAttribute('data-name', this.name);
        li.setAttribute('data-option-type', 'macro');

        const type = document.createElement('span');
        type.classList.add('type', 'monospace');
        type.textContent = '{}';
        li.append(type);

        const specs = document.createElement('span');
        specs.classList.add('specs');

        const nameEl = document.createElement('span');
        nameEl.classList.add('name', 'monospace');

        const sigText = this.#noBraces ? this.#macro.name : formatMacroSignature(this.#macro);
        for (const char of sigText) {
            const span = document.createElement('span');
            span.textContent = char;
            nameEl.append(span);
        }
        specs.append(nameEl);
        li.append(specs);

        const stopgap = document.createElement('span');
        stopgap.classList.add('stopgap');
        li.append(stopgap);

        const help = document.createElement('span');
        help.classList.add('help');
        const content = document.createElement('span');
        content.classList.add('helpContent');
        content.textContent = this.#macro.description || '';
        help.append(content);
        li.append(help);

        const aliasIcon = createAliasIndicator(this.#macro);
        if (aliasIcon) {
            aliasIcon.classList.add('macro-ac-indicator');
            li.append(aliasIcon);
        }

        return li;
    }

    /**
     * Renders the details panel content.
     * Reuses renderMacroDetails from the macro help helpers with autocomplete-specific options.
     * @returns {DocumentFragment}
     */
    renderDetails() {
        const frag = document.createDocumentFragment();

        const warning = this.#getArityWarning();
        if (warning) {
            const warningEl = this.#renderWarning(warning);
            frag.append(warningEl);
        }

        if (this.#context?.isInScopedContent) {
            const scopedInfo = this.#renderScopedContentInfo();
            if (scopedInfo) frag.append(scopedInfo);
        }

        const currentArgIndex = this.#context?.currentArgIndex ?? -1;

        // For most warnings, we can still highlight which argument we are currently at.
        // This even goes for "too many arguments" when navigating the cursor back to
        // a valid argument.
        const hightlightArgsHint = currentArgIndex >= 0;

        if (hightlightArgsHint && currentArgIndex >= 0) {
            const hint = this.#renderArgumentHint();
            if (hint) frag.append(hint);
        }

        const details = renderMacroDetails(this.#macro, { currentArgIndex: hightlightArgsHint ? currentArgIndex : -1 });

        details.classList.add('macro-ac-details');
        frag.append(details);

        return frag;
    }

    /**
     * Checks for arity-related warnings based on the current context.
     * @returns {string|null} Warning message, or null if no warning.
     */
    #getArityWarning() {
        if (!this.#context) return null;

        const argCount = this.#context.args.length;
        const maxArgs = this.#macro.maxArgs;
        const hasList = this.#macro.list !== null;

        if (!hasList && argCount > maxArgs) {
            return `Too many arguments: this macro accepts ${maxArgs === 0 ? 'no arguments' : `up to ${maxArgs} argument${maxArgs === 1 ? '' : 's'}`}, but ${argCount} provided.`;
        }

        // Check for space-separated arg on macro that doesn't support it
        // Space-separated syntax provides 1 arg; with scoped content you can provide a 2nd arg
        // So it's valid for macros with maxArgs <= 2 (or with list args)
        if (this.#context.hasSpaceArgContent) {
            if (maxArgs === 0 && !hasList) {
                return 'This macro does not accept any arguments. Remove the space or use a different macro.';
            }
            if (!hasList && maxArgs > 2) {
                return `Space-separated syntax only works for macros with up to 2 arguments. Use :: separators instead: {{${this.#macro.name}::arg1::arg2}}`;
            }
        }

        // List-arg macros can accept args even if maxArgs === 0
        if (this.#context.separatorCount > 0 && maxArgs === 0 && !hasList) {
            return 'This macro does not accept any arguments.';
        }

        if (hasList && typeof this.#macro.list === 'object') {
            const listItemCount = Math.max(0, argCount - maxArgs);
            const listMin = this.#macro.list.min ?? 0;
            const listMax = this.#macro.list.max ?? null;

            if (listItemCount < listMin) {
                const needed = listMin - listItemCount;
                return `Not enough list items yet: this macro requires at least ${listMin} item${listMin === 1 ? '' : 's'}, but only ${listItemCount} provided. Add ${needed} more.`;
            }

            if (listMax !== null && listItemCount > listMax) {
                return `Too many list items: this macro accepts at most ${listMax} item${listMax === 1 ? '' : 's'}, but ${listItemCount} provided.`;
            }
        }

        return null;
    }

    /**
     * Renders a warning banner.
     * @param {string} message - The warning message.
     * @returns {HTMLElement}
     */
    #renderWarning(message) {
        const warning = document.createElement('div');
        warning.classList.add('macro-ac-warning');

        const icon = document.createElement('i');
        icon.classList.add('fa-solid', 'fa-triangle-exclamation');
        warning.append(icon);

        const text = document.createElement('span');
        text.textContent = message;
        warning.append(text);

        return warning;
    }

    /**
     * Renders the scoped content info banner.
     * Shows when cursor is inside scoped content of an unclosed macro.
     * @returns {HTMLElement|null}
     */
    #renderScopedContentInfo() {
        if (!this.#context?.isInScopedContent) return null;

        const info = document.createElement('div');
        info.classList.add('macro-ac-scoped-info');

        // If the scoped content is optional, show a prominent OPTIONAL badge
        if (this.#context.isScopedContentOptional) {
            const optionalBadge = document.createElement('span');
            optionalBadge.classList.add('macro-ac-optional-badge');
            optionalBadge.textContent = 'OPTIONAL';
            info.append(optionalBadge);
        }

        const icon = document.createElement('i');
        icon.classList.add('fa-solid', 'fa-layer-group');
        info.append(icon);

        const text = document.createElement('span');
        const closingHint = this.#context.isScopedContentOptional
            ? `Can optionally close with <code>{{/${this.#context.scopedMacroName}}}</code>`
            : `Close with <code>{{/${this.#context.scopedMacroName}}}</code>`;
        text.innerHTML = `Typing <strong>scoped content</strong> for <code>{{${this.#context.scopedMacroName}}}</code>. ${closingHint}`;
        info.append(text);

        return info;
    }

    /**
     * Renders the current argument hint banner.
     * @returns {HTMLElement|null}
     */
    #renderArgumentHint() {
        if (!this.#context || this.#context.currentArgIndex < 0) return null;

        const argIndex = this.#context.currentArgIndex;
        const isListArg = argIndex >= this.#macro.maxArgs;

        // If we're beyond unnamed args and there's no list, no hint
        if (isListArg && !this.#macro.list) return null;

        const hint = document.createElement('div');
        hint.classList.add('macro-ac-arg-hint');

        const icon = document.createElement('i');
        icon.classList.add('fa-solid', 'fa-arrow-right');
        hint.append(icon);

        if (isListArg) {
            const listIndex = argIndex - this.#macro.maxArgs + 1;
            const totalListItems = this.#context.args.length - this.#macro.maxArgs;

            const text = document.createElement('span');
            text.innerHTML = `<strong>List item ${listIndex}</strong>${(listIndex < totalListItems ? ` (of ${totalListItems})` : '')}`;

            const listInfo = document.createElement('span');
            listInfo.classList.add('macro-ac-arg-hint-small');
            const minMax = [];
            if (this.#macro.list.min > 0) minMax.push(`min: ${this.#macro.list.min}`);
            if (this.#macro.list.max !== null) minMax.push(`max: ${this.#macro.list.max}`);
            if (minMax.length > 0) {
                listInfo.textContent = ` (list, ${minMax.join(', ')})`;
            } else {
                listInfo.textContent = ' (variable-length list)';
            }
            text.appendChild(listInfo);

            hint.append(text);
        } else {
            const argDef = this.#macro.unnamedArgDefs[argIndex];
            let optionalLabel = '';
            if (argDef?.optional) {
                optionalLabel = argDef.defaultValue !== undefined
                    ? ` <em>(optional, default: ${argDef.defaultValue === '' ? '<empty string>' : argDef.defaultValue})</em>`
                    : ' <em>(optional)</em>';
            }
            const text = document.createElement('span');
            text.innerHTML = `<strong>${argDef?.name || `Argument ${argIndex + 1}`}</strong>${optionalLabel}`;
            if (argDef?.type) {
                const typeSpan = document.createElement('code');
                typeSpan.classList.add('macro-ac-hint-type');
                if (Array.isArray(argDef.type)) {
                    typeSpan.textContent = argDef.type.join(' | ');
                    typeSpan.title = `Accepts: ${argDef.type.join(', ')}`;
                } else {
                    typeSpan.textContent = argDef.type;
                }
                text.append(' ', typeSpan);
            }
            hint.append(text);

            if (argDef?.description) {
                const descSpan = document.createElement('span');
                descSpan.classList.add('macro-ac-hint-desc');
                descSpan.textContent = ` — ${argDef.description}`;
                hint.append(descSpan);
            }

            if (argDef?.sampleValue) {
                const sampleSpan = document.createElement('span');
                sampleSpan.classList.add('macro-ac-hint-sample');
                sampleSpan.textContent = ` (e.g. ${argDef.sampleValue})`;
                hint.append(sampleSpan);
            }
        }

        return hint;
    }
}

/**
 * Autocomplete option for macro execution flags.
 * Shows flag symbol, name, and description.
 * Uses default AutoCompleteOption rendering for consistent styling.
 */
export class MacroFlagAutoCompleteOption extends AutoCompleteOption {
    /** @type {import('../macros/engine/MacroFlags.js').MacroFlagDefinition} */
    #flagDef;

    /**
     * @param {import('../macros/engine/MacroFlags.js').MacroFlagDefinition} flagDef - The flag definition.
     */
    constructor(flagDef) {
        super(flagDef.type, '🚩');
        this.#flagDef = flagDef;
    }

    /** @returns {import('../macros/engine/MacroFlags.js').MacroFlagDefinition} */
    get flagDefinition() {
        return this.#flagDef;
    }

    /**
     * Renders the autocomplete list item for this flag.
     * Uses the same structure as other autocomplete options for consistent styling.
     * @returns {HTMLElement}
     */
    renderItem() {
        const li = this.makeItem(
            `${this.#flagDef.type} ${this.#flagDef.name}`, // Display: "? Optional"
            '🚩',
            this.#flagDef.description + (this.#flagDef.implemented ? '' : ' (planned)'), // helpString
        );
        li.setAttribute('data-name', this.name);
        li.setAttribute('data-option-type', 'flag');
        return li;
    }

    /**
     * Renders the details panel for this flag.
     * @returns {DocumentFragment}
     */
    renderDetails() {
        const frag = document.createDocumentFragment();

        const details = document.createElement('div');
        details.classList.add('macro-flag-details');

        const header = document.createElement('h3');
        header.classList.add('macro-flag-details-header');
        header.innerHTML = `<code>${this.#flagDef.type}</code> ${this.#flagDef.name} Flag`;
        details.append(header);

        const desc = document.createElement('p');
        desc.classList.add('macro-flag-details-desc');
        desc.textContent = this.#flagDef.description;
        details.append(desc);

        const status = document.createElement('p');
        status.classList.add('macro-flag-details-status');
        status.innerHTML = `<strong>Status:</strong> ${this.#flagDef.implemented ? 'Implemented' : 'Planned for future release'}`;
        details.append(status);

        if (this.#flagDef.affectsParser) {
            const parserNote = document.createElement('p');
            parserNote.classList.add('macro-flag-details-note');
            parserNote.innerHTML = '<em>This flag affects how the macro is parsed.</em>';
            details.append(parserNote);
        }

        frag.append(details);
        return frag;
    }
}

/**
 * Autocomplete option for closing a scoped macro.
 * Suggests {{/macroName}} to close an unclosed scoped macro.
 */
export class MacroClosingTagAutoCompleteOption extends AutoCompleteOption {
    /** @type {string} */
    #macroName;

    /** @type {string} */
    #paddingBefore;

    /** @type {string} */
    #paddingAfter;

    /** @type {boolean} */
    #isOptional;

    /** @type {number} */
    #nestingLevel;

    /**
     * @param {string} macroName - The name of the macro to close.
     * @param {Object} [options] - Optional configuration.
     * @param {string} [options.paddingBefore=''] - Whitespace after {{ in opening tag (target padding).
     * @param {string} [options.paddingAfter=''] - Whitespace before }} in opening tag (target padding).
     * @param {string} [options.currentPadding=''] - Whitespace the user has already typed after {{.
     * @param {boolean} [options.isOptional=false] - Whether this closing tag is for an optional scope.
     * @param {number} [options.nestingLevel=0] - Nesting level (0 = innermost).
     */
    constructor(macroName, options = {}) {
        const closingTag = `/${macroName}`;
        super(closingTag, '{/');
        this.#macroName = macroName;
        this.#paddingBefore = options.paddingBefore ?? '';
        this.#paddingAfter = options.paddingAfter ?? '';
        this.#isOptional = options.isOptional ?? false;
        this.#nestingLevel = options.nestingLevel ?? 0;

        const currentPadding = options.currentPadding ?? '';
        this.replacementStartOffset = -currentPadding.length;

        this.valueProvider = () => {
            return `${this.#paddingBefore}/${macroName}${this.#paddingAfter}}}`;
        };

        this.makeSelectable = true;

        this.nameOffset = 2;

        this.sortPriority = 1;
    }

    /** @returns {string} */
    get macroName() {
        return this.#macroName;
    }

    /**
     * Renders the autocomplete list item for this closing tag.
     * Uses the same structure as other macro options for consistent styling.
     * @returns {HTMLElement}
     */
    renderItem() {
        const li = document.createElement('li');
        li.classList.add('item', 'macro-ac-item');

        const type = document.createElement('span');
        type.classList.add('type', 'monospace');
        type.textContent = this.typeIcon;
        li.append(type);

        const specs = document.createElement('span');
        specs.classList.add('specs');

        const nameEl = document.createElement('span');
        nameEl.classList.add('name', 'monospace');
        const displayName = `{{/${this.#macroName}}}`;
        for (const char of displayName) {
            const span = document.createElement('span');
            span.textContent = char;
            nameEl.append(span);
        }
        specs.append(nameEl);
        li.append(specs);

        const stopgap = document.createElement('span');
        stopgap.classList.add('stopgap');
        li.append(stopgap);

        const help = document.createElement('span');
        help.classList.add('help');
        const content = document.createElement('span');
        content.classList.add('helpContent');

        if (this.#isOptional) {
            const optionalBadge = document.createElement('span');
            optionalBadge.classList.add('macro-ac-optional-badge', 'macro-ac-optional-badge-small');
            optionalBadge.textContent = 'OPTIONAL';
            content.append(optionalBadge);
            content.append(' ');

            const nestingInfo = this.#nestingLevel > 0 ? ` (nested ${this.#nestingLevel} level${this.#nestingLevel > 1 ? 's' : ''} deep)` : '';
            content.append(document.createTextNode(`Optionally close {{${this.#macroName}}}${nestingInfo}`));
        } else {
            content.textContent = `Close the {{${this.#macroName}}} scoped macro.`;
        }

        help.append(content);
        li.append(help);

        return li;
    }

    /**
     * Renders the details panel for this closing tag.
     * @returns {DocumentFragment}
     */
    renderDetails() {
        const frag = document.createDocumentFragment();

        const details = document.createElement('div');
        details.classList.add('macro-closing-tag-details');

        if (this.#isOptional) {
            const optionalBadge = document.createElement('span');
            optionalBadge.classList.add('macro-ac-optional-badge');
            optionalBadge.textContent = 'OPTIONAL';
            details.append(optionalBadge);
        }

        const header = document.createElement('h3');
        header.innerHTML = `Close <code>{{${this.#macroName}}}</code>`;
        details.append(header);

        const desc = document.createElement('p');
        if (this.#isOptional) {
            const nestingInfo = this.#nestingLevel > 0 ? ` This scope is nested ${this.#nestingLevel} level${this.#nestingLevel > 1 ? 's' : ''} deep.` : '';
            desc.textContent = `Optionally inserts the closing tag {{/${this.#macroName}}}. The scoped content for this macro is optional - you can close it or leave it open.${nestingInfo}`;
        } else {
            desc.textContent = `Inserts the closing tag {{/${this.#macroName}}} to complete the scoped macro. The content between the opening and closing tags will be passed as the last argument.`;
        }
        details.append(desc);

        frag.append(details);
        return frag;
    }
}

/**
 * Parses the macro text to determine current argument context.
 * Handles leading whitespace and flags before the identifier.
 *
 * @param {string} macroText - The text inside {{ }}, e.g., "roll::1d20" or "!user" or "  description  ".
 * @param {number} cursorOffset - Cursor position within macroText.
 * @returns {MacroAutoCompleteContext}
 */
export function parseMacroContext(macroText, cursorOffset) {
    let i = 0;

    // Skip leading whitespace (but NOT newlines - those stop macro parsing for autocomplete)
    while (i < macroText.length && /[ \t]/.test(macroText[i])) {
        i++;
    }

    // Extract flags (special symbols before the identifier)
    // Track position after each flag to determine which flag cursor is on
    // Special case: `/` followed by identifier chars is a closing tag, not a flag
    const flags = [];
    const flagEndPositions = []; // Position right after each flag (before any whitespace)
    while (i < macroText.length) {
        const char = macroText[i];
        // Check if this looks like a closing tag: `/` followed by an identifier character
        if (char === '/' && i + 1 < macroText.length && /[a-zA-Z/]/.test(macroText[i + 1])) {
            // This is a closing tag identifier, not a flag - stop parsing flags
            break;
        }
        if (ValidFlagSymbols.has(char)) {
            flags.push(char);
            i++;
            flagEndPositions.push(i); // Position right after this flag
            // Skip whitespace between flags (but NOT newlines - those stop macro parsing for autocomplete)
            while (i < macroText.length && /[ \t]/.test(macroText[i])) {
                i++;
            }
        } else {
            break;
        }
    }

    // Determine which flag cursor is currently on (if any)
    // The "current" flag is the last one typed when cursor is still in the flags area
    // This ensures the last typed flag shows at the top of the autocomplete list
    let currentFlag = null;
    if (flags.length > 0) {
        // If cursor is at or after the last flag position but before identifier starts,
        // the last flag is the "current" one (just typed)
        const lastFlagEnd = flagEndPositions[flagEndPositions.length - 1];
        if (cursorOffset >= lastFlagEnd - 1) {
            currentFlag = flags[flags.length - 1];
        }
    }

    // Now parse the identifier and arguments starting from position i
    const remainingText = macroText.slice(i);
    const parts = [];
    /** @type {{ start: number, end: number }[]} */
    const separatorPositions = []; // Track positions of :: separators
    let currentPart = '';
    let partStart = i;
    let j = 0;

    // Track nesting depth to skip :: inside nested macros
    let nestedDepth = 0;
    // Track if we've seen a :: separator - newlines before first :: should stop parsing
    let hasSeenSeparator = false;
    // Track if we broke early (e.g., at a newline)
    let brokeEarly = false;
    while (j < remainingText.length) {
        // Before the first :: separator, newlines should stop parsing
        // This prevents text on the next line from being considered part of the identifier/space-arg
        if (!hasSeenSeparator && nestedDepth === 0 && (remainingText[j] === '\n' || remainingText[j] === '\r')) {
            // Stop parsing here - don't include the newline or anything after
            brokeEarly = true;
            break;
        }
        // Track nested macro braces
        if (remainingText[j] === '{' && remainingText[j + 1] === '{') {
            nestedDepth++;
            currentPart += '{{';
            j += 2;
            continue;
        }
        if (remainingText[j] === '}' && remainingText[j + 1] === '}') {
            nestedDepth = Math.max(0, nestedDepth - 1);
            currentPart += '}}';
            j += 2;
            continue;
        }
        // Only count :: as separator when not inside nested macros
        if (nestedDepth === 0 && remainingText[j] === ':' && remainingText[j + 1] === ':') {
            parts.push({ text: currentPart, start: partStart, end: i + j });
            separatorPositions.push({ start: i + j, end: i + j + 2 });
            currentPart = '';
            j += 2;
            partStart = i + j;
            hasSeenSeparator = true;
        } else {
            currentPart += remainingText[j];
            j++;
        }
    }
    // Push the last part - use correct end position if we broke early.
    // If we broke early (at a newline) AND cursor is past that point, don't push -
    // this filters out text on the next line from being considered part of this macro.
    // But if we didn't break early (cursor at end of closed macro), always push.
    const lastPartEnd = brokeEarly ? i + j : macroText.length;
    const shouldPushLastPart = !brokeEarly || cursorOffset <= lastPartEnd;
    if (shouldPushLastPart) {
        parts.push({ text: currentPart, start: partStart, end: lastPartEnd });
    }

    // Determine if cursor is in the flags area (at or before identifier starts)
    const identifierStartPos = parts[0]?.start ?? i;
    const isInFlagsArea = cursorOffset <= identifierStartPos;

    // Check if cursor is on a partial separator (single ':' that might become '::')
    const isTypingSeparator = remainingText.length > 0 &&
        cursorOffset > identifierStartPos &&
        macroText[cursorOffset - 1] === ':' &&
        macroText[cursorOffset] !== ':' &&
        (cursorOffset < 2 || macroText[cursorOffset - 2] !== ':');

    // Parse identifier and space-separated argument from the first part
    // "roll 1d6" -> identifier="roll", spaceArg="1d6"
    // "reverse " -> identifier="reverse", spaceArg="" (just whitespace, no content yet)
    const firstPartText = parts[0]?.text || '';
    const trimmedFirstPart = firstPartText.trimStart();
    const firstSpaceInIdentifier = trimmedFirstPart.search(/\s/);

    let identifierOnly;
    let spaceArgText = '';
    let hasSpaceAfterIdentifier = false;

    if (firstSpaceInIdentifier > 0 && separatorPositions.length === 0) {
        // There's whitespace inside the first part - split identifier from space-arg
        identifierOnly = trimmedFirstPart.slice(0, firstSpaceInIdentifier);
        const afterIdentifier = trimmedFirstPart.slice(firstSpaceInIdentifier);
        // Check if there's actual content after the whitespace (not just spaces or ::)
        const contentAfterSpace = afterIdentifier.trimStart();
        hasSpaceAfterIdentifier = afterIdentifier.length > 0; // Has at least a space

        if (contentAfterSpace.length > 0 && !contentAfterSpace.startsWith(':')) {
            // There's actual argument content after the space
            spaceArgText = contentAfterSpace;
        }
    } else {
        identifierOnly = trimmedFirstPart.trimEnd();
    }

    // Calculate identifier end position (for space-after-identifier detection)
    const identifierEndPos = identifierStartPos + (firstPartText.length - firstPartText.trimStart().length) + identifierOnly.length;

    // Determine which part the cursor is in
    let currentArgIndex = -1;

    // Only consider being in an argument if we've passed a separator
    if (separatorPositions.length > 0) {
        // Find which argument we're in based on separator positions
        for (let sepIdx = 0; sepIdx < separatorPositions.length; sepIdx++) {
            const sep = separatorPositions[sepIdx];
            if (cursorOffset >= sep.end) {
                // We're past this separator, so we're in at least this argument
                currentArgIndex = sepIdx;
            }
        }
    } else if (spaceArgText.length > 0 || (hasSpaceAfterIdentifier && cursorOffset > identifierEndPos)) {
        // Space-separated arg: either has content, or cursor is past identifier+space
        currentArgIndex = 0;
    }

    // If typing a separator, we're still on identifier/previous arg, not the next one
    if (isTypingSeparator) {
        currentArgIndex = -1;
    }

    const leftPadding = macroText.match(/^\s+/)?.[0] ?? '';

    // Clean identifier: strip trailing colons (for partial :: typing)
    // Also strip trailing single } (for partial }} typing) - but only if no separators/args
    let cleanIdentifier = identifierOnly.replace(/:+$/, '');
    let isTypingClosingBrace = false;
    if (separatorPositions.length === 0 && !hasSpaceAfterIdentifier && cleanIdentifier.endsWith('}')) {
        // Typing first closing brace on a standalone macro like {{char}
        cleanIdentifier = cleanIdentifier.slice(0, -1);
        isTypingClosingBrace = true;
    }

    // Build args array - include space-separated arg if present
    // Trim args like the macro engine does
    let args = parts.slice(1).map(p => p.text.trim());
    if (spaceArgText.length > 0) {
        args = [spaceArgText, ...args];
    }

    return {
        fullText: macroText,
        cursorOffset,
        paddingBefore: leftPadding,
        identifier: cleanIdentifier,
        identifierStart: identifierStartPos,
        isInFlagsArea,
        flags,
        currentFlag,
        args,
        currentArgIndex,
        isTypingSeparator,
        isTypingClosingBrace,
        hasSpaceAfterIdentifier,
        hasSpaceArgContent: spaceArgText.length > 0,
        separatorCount: separatorPositions.length,
    };
}

/**
 * A simple, generic autocomplete option for displaying basic items with name, symbol, and description.
 * Useful for simple options like inversion markers, prefixes, etc. without needing a full custom class.
 *
 * @extends AutoCompleteOption
 */
export class SimpleAutoCompleteOption extends AutoCompleteOption {
    /** @type {string} */
    #description;

    /** @type {string|null} */
    #detailedDescription;

    /**
     * @param {Object} config - Configuration for the option.
     * @param {string} config.name - The option name/key (used for matching).
     * @param {string} [config.symbol=' '] - Icon/symbol shown in the type column.
     * @param {string} [config.description=''] - Short description shown inline.
     * @param {string} [config.detailedDescription] - Longer description for details panel (supports HTML). Falls back to description if not provided.
     * @param {string} [config.type='simple'] - Type identifier for CSS/data attributes.
     */
    constructor({ name, symbol = ' ', description = '', detailedDescription = null, type = 'simple' }) {
        super(name, symbol, type);
        this.#description = description;
        this.#detailedDescription = detailedDescription;
    }

    /** @returns {string} */
    get description() {
        return this.#description;
    }

    /** @returns {string} */
    get detailedDescription() {
        return this.#detailedDescription ?? this.#description;
    }

    /**
     * @returns {HTMLElement}
     */
    renderItem() {
        const li = document.createElement('li');
        li.classList.add('item');
        li.setAttribute('data-name', this.name);
        li.setAttribute('data-option-type', this.type);

        const typeSpan = document.createElement('span');
        typeSpan.classList.add('type', 'monospace');
        typeSpan.textContent = this.typeIcon;
        li.append(typeSpan);

        const specs = document.createElement('span');
        specs.classList.add('specs');
        const nameSpan = document.createElement('span');
        nameSpan.classList.add('name', 'monospace');
        this.name.split('').forEach(char => {
            const span = document.createElement('span');
            span.textContent = char;
            nameSpan.append(span);
        });
        specs.append(nameSpan);
        li.append(specs);

        const stopgap = document.createElement('span');
        stopgap.classList.add('stopgap');
        li.append(stopgap);

        const help = document.createElement('span');
        help.classList.add('help');
        const content = document.createElement('span');
        content.classList.add('helpContent');
        content.textContent = this.#description;
        help.append(content);
        li.append(help);

        return li;
    }

    /**
     * @returns {DocumentFragment}
     */
    renderDetails() {
        const frag = document.createDocumentFragment();

        const specs = document.createElement('div');
        specs.classList.add('specs');
        const nameDiv = document.createElement('div');
        nameDiv.classList.add('name', 'monospace');
        nameDiv.textContent = this.name;
        specs.append(nameDiv);
        frag.append(specs);

        if (this.detailedDescription) {
            const helpDiv = document.createElement('div');
            helpDiv.classList.add('help');
            helpDiv.innerHTML = this.detailedDescription;
            frag.append(helpDiv);
        }

        return frag;
    }
}
