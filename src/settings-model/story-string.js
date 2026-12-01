import Handlebars from 'handlebars';

import { storyMarker, storyPromptOrderOf } from '../../public/scripts/story-prompts.js';

/** @typedef {import('../../public/scripts/story-prompts.js').StoryPrompt} StoryPrompt */

/**
 * A part of a story string its list leaves out, as written.
 * @typedef {object} Unconverted
 * @property {string} part
 * @property {boolean} renderedNothing a field the story string renderer didn't know, which it rendered as nothing
 */

const OUTLET_REFERENCE = /\{\{\s*outlet\s*::\s*([^{}]*?)\s*\}\}/gi;

/** @type {Readonly<Record<string, string>>} */
const FIELD_MARKERS = Object.freeze({
    system: 'main',
    description: 'charDescription',
    personality: 'charPersonality',
    scenario: 'scenario',
    persona: 'personaDescription',
    wiBefore: 'worldInfoBefore',
    loreBefore: 'worldInfoBefore',
    wiAfter: 'worldInfoAfter',
    loreAfter: 'worldInfoAfter',
    anchorBefore: 'anchorBefore',
    anchorAfter: 'anchorAfter',
    mesExamples: 'dialogueExamples',
    mesExamplesRaw: 'dialogueExamplesRaw',
});

const NAMES = Object.freeze(['char', 'user']);

// No helper or field has these names: they render nothing.
const NOTHING = Object.freeze(['trim']);

/**
 * A story string from before the injection anchors existed (no `story_string_position`) gets them, at its start and
 * end, as rendering it did.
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
 * @returns {string | null} the field a plain `{{field}}` names, or null for anything else
 */
function fieldOf(node) {
    if (node?.type !== 'MustacheStatement' && node?.type !== 'PathExpression') return null;
    const path = node.type === 'PathExpression' ? node : node.path;
    if (path?.type !== 'PathExpression' || path.data || path.depth !== 0 || path.parts.length !== 1) return null;
    if (node.type === 'MustacheStatement' && (node.params.length || node.hash)) return null;
    return path.parts[0];
}

/**
 * Converts a Handlebars story string into a context template's list: each `{{#if field}}…{{field}}…{{/if}}` becomes
 * the marker for that field with the block's text around the field as its prefix and suffix, bare `{{field}}` a marker
 * without them, and the text between them literal entries. The list renders what the story string rendered.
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
     * @param {{ prefix: string, suffix: string, otherwise: string } | null} [wrapped] an if-block's text around the field,
     *   and its else branch's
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
     * @returns {string | null} the literal text a node in a run of text renders, or null when it isn't one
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
 * @returns {boolean} whether it renders text with no field of the story string in it
 */
function isText(node) {
    if (node.type === 'ContentStatement' || node.type === 'CommentStatement') return true;
    const field = fieldOf(node);
    return field !== null && !Object.hasOwn(FIELD_MARKERS, field);
}

/**
 * An `{{#if field}}…{{field}}…{{/if}}` block, with a plain `{{else}}` branch or none.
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
 * A context template with its story string converted into its list (`prompts` and `prompt_order`, as chat
 * completion's), and what couldn't be converted.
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
 * @param {string} where
 * @param {Unconverted[]} unconverted
 * @returns {string[]}
 */
export function unconvertedWarnings(where, unconverted) {
    return unconverted.map(({ part, renderedNothing }) => (renderedNothing
        ? `${where}: ${part} rendered nothing in a story string; left out`
        : `${where}: the story string's ${part} couldn't be converted into the prompt list; left out`));
}

const STORY_STRING_FIELD = 'template.context/story_string';

/**
 * One place's statements with the story string it states, if any, stated as the list it converts into.
 * @param {Record<string, unknown>} overrides
 * @param {string} where
 * @param {string[]} warnings
 * @returns {Record<string, unknown> | null} null when it states no story string
 */
export function overridesWithStoryPrompts(overrides, where, warnings) {
    if (!overrides || !Object.hasOwn(overrides, STORY_STRING_FIELD)) return null;
    const { [STORY_STRING_FIELD]: value, ...rest } = overrides;
    if (typeof value !== 'string') return { ...rest, 'template.context/prompts': value, 'template.context/prompt_order': value };
    const { prompts, unconverted } = storyStringToPrompts(value);
    warnings.push(...unconvertedWarnings(where, unconverted));
    return { ...rest, 'template.context/prompts': prompts, 'template.context/prompt_order': storyPromptOrderOf(prompts) };
}
