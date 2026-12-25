import Handlebars from 'handlebars';

import { storyMarker, storyPromptOrderOf } from '../../public/scripts/story-prompts.js';

/** @typedef {import('../../public/scripts/story-prompts.js').StoryPrompt} StoryPrompt */

/**
 * Story string source text left out of the prompt list.
 * @typedef {object} Unconverted
 * @property {string} part
 * @property {boolean} renderedNothing an unknown field, which the story string renderer rendered as ''
 */

const OUTLET_REFERENCE = /\{\{\s*outlet\s*::\s*([^{}]*?)\s*\}\}/gi;

/** @type {Readonly<Record<string, string>>} */
const FIELD_MARKERS = Object.freeze({
    system: 'system_prompt',
    description: 'char_description',
    personality: 'char_personality',
    scenario: 'scenario',
    persona: 'persona_description',
    wiBefore: 'world_info_before',
    loreBefore: 'world_info_before',
    wiAfter: 'world_info_after',
    loreAfter: 'world_info_after',
    anchorBefore: 'extension_prompts_before',
    anchorAfter: 'extension_prompts_after',
    mesExamples: 'chat_examples',
    mesExamplesRaw: 'chat_examples_raw',
});

/** Upstream's story string where no context template was ever chosen. It has no place for lorebook entries. */
const UNCHOSEN = '{{#if system}}{{system}}\n{{/if}}{{#if description}}{{description}}\n{{/if}}{{#if personality}}{{char}}\'s personality: {{personality}}\n{{/if}}{{#if scenario}}Scenario: {{scenario}}\n{{/if}}{{#if persona}}{{persona}}\n{{/if}}';

const NAMES = Object.freeze(['char', 'user']);

// Not a helper or field; renders ''.
const NOTHING = Object.freeze(['trim']);

/**
 * A story string without `story_string_position` predates injection anchors; add `anchorBefore` at the start and
 * `anchorAfter` at the end, as upstream's renderer did.
 * @param {{ story_string?: string, story_string_position?: number }} context
 * @returns {string}
 */
function withAnchors(context) {
    let storyString = context.story_string || '';
    if (Object.hasOwn(context, 'story_string_position')) return storyString;
    const add = (/** @type {string} */ field, /** @type {'start'|'end'} */ position) => {
        if (storyString.includes(`{{${field}}}`)) return;
        const fieldTemplate = `{{#if ${field}}}{{${field}}}\n{{/if}}`;
        const firstCurly = storyString.includes('{{') ? storyString.indexOf('{{') : 0;
        const lastCurly = storyString.includes('}}') ? storyString.lastIndexOf('}}') + '}}'.length : storyString.length;
        const lastTrim = storyString.includes('{{trim}}') ? storyString.lastIndexOf('{{trim}}') : storyString.length;
        const end = Math.min(lastTrim, lastCurly);
        storyString = position === 'start'
            ? storyString.substring(0, firstCurly) + fieldTemplate + storyString.substring(firstCurly)
            : storyString.substring(0, end) + fieldTemplate + storyString.substring(end);
    };
    add('anchorBefore', 'start');
    add('anchorAfter', 'end');
    return storyString;
}

/**
 * @param {any} node
 * @returns {string | null} the field of a plain `{{field}}`, else null
 */
function fieldOf(node) {
    if (node?.type !== 'MustacheStatement' && node?.type !== 'PathExpression') return null;
    const path = node.type === 'PathExpression' ? node : node.path;
    if (path?.type !== 'PathExpression' || path.data || path.depth !== 0 || path.parts.length !== 1) return null;
    if (node.type === 'MustacheStatement' && (node.params.length || node.hash)) return null;
    return path.parts[0];
}

/**
 * Converts a Handlebars story string to a prompt list that renders the same text. `{{#if field}}…{{field}}…{{/if}}`
 * becomes the field's marker with the surrounding block text as prefix and suffix; a bare `{{field}}` becomes a plain
 * marker; text between them becomes literal entries.
 * @param {string} storyString
 * @returns {{ prompts: StoryPrompt[], unconverted: Unconverted[] }}
 */
export function storyStringToPrompts(storyString) {
    const source = String(storyString ?? '').replace(OUTLET_REFERENCE, reference => `\\${reference}`);
    /** @type {Unconverted[]} */
    const unconverted = [];

    /** @type {any} */
    let ast;
    try {
        ast = Handlebars.parse(source);
    } catch (error) {
        return { prompts: [], unconverted: [{ part: `the whole story string (${error instanceof Error ? error.message.split('\n')[0] : String(error)})`, renderedNothing: false }] };
    }

    const lineStarts = [0];
    for (let i = 0; i < source.length; i++) if (source[i] === '\n') lineStarts.push(i + 1);
    const written = (/** @type {any} */ node) => {
        const offset = (/** @type {{ line: number, column: number }} */ at) => lineStarts[at.line - 1] + at.column;
        return source.slice(offset(node.loc.start), offset(node.loc.end)).replace(/\\(\{\{\s*outlet\s*::)/gi, '$1');
    };

    /** @type {StoryPrompt[]} */
    const prompts = [];
    let literal = '';
    let texts = 0;
    const flush = () => {
        if (literal === '') return;
        texts++;
        prompts.push({ identifier: `storyText${texts}`, name: `Text ${texts}`, content: literal });
        literal = '';
    };
    /**
     * @param {string} field
     * @param {any} node
     * @param {{ prefix: string, suffix: string, otherwise: string } | null} [wrapped] if-block text around the field;
     *   `otherwise` is the else branch
     */
    const addMarker = (field, node, wrapped = null) => {
        const identifier = FIELD_MARKERS[field];
        if (prompts.some(prompt => prompt.identifier === identifier)) {
            unconverted.push({ part: written(node), renderedNothing: false });
            return;
        }
        flush();
        if (!wrapped) {
            prompts.push(storyMarker(identifier));
            return;
        }
        prompts.push(storyMarker(identifier, wrapped.prefix, wrapped.suffix, { not: { empty: identifier } }));
        if (wrapped.otherwise === '') return;
        literal = wrapped.otherwise;
        flush();
        prompts[prompts.length - 1].when = { empty: identifier };
    };

    /**
     * @param {any} node
     * @returns {string | null} the node's literal text, or null if it isn't text
     */
    const textOf = node => {
        if (node.type === 'ContentStatement') return node.value;
        if (node.type === 'CommentStatement') return '';
        const field = fieldOf(node);
        if (field !== null && NAMES.includes(field)) return `{{${field}}}`;
        if (field !== null && NOTHING.includes(field)) return '';
        if (field !== null && !Object.hasOwn(FIELD_MARKERS, field)) {
            unconverted.push({ part: written(node), renderedNothing: true });
            return '';
        }
        return null;
    };

    for (const node of ast.body) {
        const text = textOf(node);
        if (text !== null) {
            literal += text;
            continue;
        }
        const field = fieldOf(node);
        if (field !== null) {
            addMarker(field, node);
            continue;
        }
        const wrapped = node.type === 'BlockStatement' ? wrappedField(node, textOf) : null;
        if (wrapped) addMarker(wrapped.field, node, wrapped);
        else unconverted.push({ part: written(node), renderedNothing: false });
    }
    flush();
    return { prompts, unconverted };
}

/**
 * @param {any} node
 * @returns {boolean} true if the node renders text without a FIELD_MARKERS field
 */
function isText(node) {
    if (node.type === 'ContentStatement' || node.type === 'CommentStatement') return true;
    const field = fieldOf(node);
    return field !== null && !Object.hasOwn(FIELD_MARKERS, field);
}

/**
 * Matches `{{#if field}}…{{field}}…{{/if}}`, optionally with a plain `{{else}}` branch.
 * @param {any} block
 * @param {(node: any) => string | null} textOf
 * @returns {{ field: string, prefix: string, suffix: string, otherwise: string } | null}
 */
function wrappedField(block, textOf) {
    if (fieldOf(block.path) !== 'if' || block.params.length !== 1 || block.hash) return null;
    if (block.inverse && (block.inverse.chained || !block.inverse.body.every(isText))) return null;
    const field = fieldOf(block.params[0]);
    if (field === null || !Object.hasOwn(FIELD_MARKERS, field)) return null;
    const body = block.program.body;
    const at = body.findIndex((/** @type {any} */ node) => !isText(node));
    if (at < 0 || fieldOf(body[at]) === null || FIELD_MARKERS[fieldOf(body[at]) ?? ''] !== FIELD_MARKERS[field]) return null;
    const around = [body.slice(0, at), body.slice(at + 1)];
    if (!around[1].every(isText)) return null;
    const [prefix, suffix] = around.map(nodes => nodes.map(textOf).join(''));
    const otherwise = block.inverse ? block.inverse.body.map(textOf).join('') : '';
    return { field, prefix, suffix, otherwise };
}

/**
 * Replaces `story_string` with `prompts` and `prompt_order` (chat completion format).
 * @param {Record<string, any>} context
 * @returns {{ context: Record<string, any>, unconverted: Unconverted[] }}
 */
export function contextWithStoryPrompts(context) {
    if (typeof context?.story_string !== 'string') return { context, unconverted: [] };
    const { prompts, unconverted } = storyStringToPrompts(withAnchors(context));
    /** @type {Record<string, any>} */
    const converted = { ...context, prompts, prompt_order: storyPromptOrderOf(prompts) };
    delete converted.story_string;
    return { context: converted, unconverted };
}

/**
 * `context` without a story string nobody chose, so that our default applies.
 * @param {Record<string, any>} context the settings', not a template's
 * @returns {Record<string, any>}
 */
export function withoutUnchosenStory(context) {
    if (context.story_string !== UNCHOSEN) return context;
    const left = { ...context };
    delete left.story_string;
    return left;
}

/**
 * @param {string} where
 * @param {Unconverted[]} unconverted
 * @returns {string[]}
 */
export function unconvertedWarnings(where, unconverted) {
    return unconverted.map(({ part, renderedNothing }) => (renderedNothing
        ? `${where}: dropped ${part}: renders nothing`
        : `${where}: cannot convert ${part} to prompt list; dropped`));
}
