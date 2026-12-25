import Handlebars from 'handlebars';

/**
 * Text, or one of the layout's places (`LAYOUT_PLACES`) with the text around it. `otherwise` stands in for all of it
 * where nothing goes to that place.
 * @typedef {{ place: null, text: string } | { place: string, prefix: string, suffix: string, otherwise?: string }} StoryPart
 */

/**
 * Something of a story string that isn't kept as it was.
 * @typedef {object} Lost
 * @property {string} part its source
 * @property {boolean} renderedNothing an unknown field, which the story string renderer rendered as ''
 * @property {boolean} [changed] kept, but otherwise than it was; `part` says how
 */

const OUTLET_REFERENCE = /\{\{\s*outlet\s*::\s*([^{}]*?)\s*\}\}/gi;

/** @type {Readonly<Record<string, string>>} */
const PLACE_OF_FIELD = Object.freeze({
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
    mesExamplesRaw: 'chat_examples',
});

/** Upstream's field for each place, of several the first. @type {Readonly<Record<string, string>>} */
export const FIELD_OF_PLACE = Object.freeze(Object.fromEntries(Object.entries(PLACE_OF_FIELD).reverse().map(([field, place]) => [place, field])));

/** @param {string} field @returns {string | undefined} */
export const placeOfField = field => (Object.hasOwn(PLACE_OF_FIELD, field) ? PLACE_OF_FIELD[field] : undefined);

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
 * What a Handlebars story string is made of. `{{#if field}}…{{field}}…{{/if}}` is the field's place with the text
 * around it, a bare `{{field}}` its place; what is between them is text.
 * @param {string} storyString
 * @returns {{ parts: StoryPart[], lost: Lost[] }}
 */
function partsOfStoryString(storyString) {
    const source = String(storyString ?? '').replace(OUTLET_REFERENCE, reference => `\\${reference}`);
    /** @type {Lost[]} */
    const lost = [];

    /** @type {any} */
    let ast;
    try {
        ast = Handlebars.parse(source);
    } catch (error) {
        return { parts: [], lost: [{ part: `the whole story string (${error instanceof Error ? error.message.split('\n')[0] : String(error)})`, renderedNothing: false }] };
    }

    const lineStarts = [0];
    for (let i = 0; i < source.length; i++) if (source[i] === '\n') lineStarts.push(i + 1);
    const written = (/** @type {any} */ node) => {
        const offset = (/** @type {{ line: number, column: number }} */ at) => lineStarts[at.line - 1] + at.column;
        return source.slice(offset(node.loc.start), offset(node.loc.end)).replace(/\\(\{\{\s*outlet\s*::)/gi, '$1');
    };

    /** @type {StoryPart[]} */
    const parts = [];
    let literal = '';
    const flush = () => {
        if (literal !== '') parts.push({ place: null, text: literal });
        literal = '';
    };
    /**
     * @param {string} field
     * @param {any} node
     * @param {{ prefix: string, suffix: string, otherwise?: string }} [around] the text around the field in its block
     */
    const addPlace = (field, node, around = { prefix: '', suffix: '' }) => {
        const place = PLACE_OF_FIELD[field];
        if (parts.some(part => part.place === place)) {
            lost.push({ part: written(node), renderedNothing: false });
            return;
        }
        flush();
        parts.push({ place, ...around });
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
        if (field !== null && !Object.hasOwn(PLACE_OF_FIELD, field)) {
            lost.push({ part: written(node), renderedNothing: true });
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
            addPlace(field, node);
            continue;
        }
        const wrapped = node.type === 'BlockStatement' ? wrappedField(node, textOf) : null;
        if (wrapped) {
            const { field: name, ...around } = wrapped;
            addPlace(name, node, around);
        } else lost.push({ part: written(node), renderedNothing: false });
    }
    flush();
    return { parts, lost };
}

/**
 * @param {any} node
 * @returns {boolean} true if the node renders text without a PLACE_OF_FIELD field
 */
function isText(node) {
    if (node.type === 'ContentStatement' || node.type === 'CommentStatement') return true;
    const field = fieldOf(node);
    return field !== null && !Object.hasOwn(PLACE_OF_FIELD, field);
}

/**
 * Matches `{{#if field}}…{{field}}…{{/if}}`, optionally with a plain `{{else}}` branch.
 * @param {any} block
 * @param {(node: any) => string | null} textOf
 * @returns {{ field: string, prefix: string, suffix: string, otherwise?: string } | null}
 */
function wrappedField(block, textOf) {
    if (fieldOf(block.path) !== 'if' || block.params.length !== 1 || block.hash) return null;
    if (block.inverse && (block.inverse.chained || !block.inverse.body.every(isText))) return null;
    const field = fieldOf(block.params[0]);
    if (field === null || !Object.hasOwn(PLACE_OF_FIELD, field)) return null;
    const body = block.program.body;
    const at = body.findIndex((/** @type {any} */ node) => !isText(node));
    if (at < 0 || fieldOf(body[at]) === null || PLACE_OF_FIELD[fieldOf(body[at]) ?? ''] !== PLACE_OF_FIELD[field]) return null;
    const around = [body.slice(0, at), body.slice(at + 1)];
    if (!around[1].every(isText)) return null;
    const [prefix, suffix] = around.map(nodes => nodes.map(textOf).join(''));
    const otherwise = block.inverse ? block.inverse.body.map(textOf).join('') : '';
    return { field, prefix, suffix, ...(otherwise === '' ? {} : { otherwise }) };
}

/** This app's former identifiers in a context template's lists, by which its bundled files still go. */
const FORMER_IDS = Object.freeze({
    main: 'system_prompt', charDescription: 'char_description', charPersonality: 'char_personality', personaDescription: 'persona_description',
    worldInfoBefore: 'world_info_before', worldInfoAfter: 'world_info_after', anchorBefore: 'extension_prompts_before', anchorAfter: 'extension_prompts_after',
    dialogueExamples: 'chat_examples', dialogueExamplesRaw: 'chat_examples', chat_examples_raw: 'chat_examples',
});
const placeOfFormer = (/** @type {string} */ id) => (Object.hasOwn(FORMER_IDS, id) ? FORMER_IDS[/** @type {keyof typeof FORMER_IDS} */ (id)] : id);

/**
 * What `context` puts before the chat: its story string, or the lists (`prompts` in `prompt_order`) this app once
 * converted it to.
 * @param {Record<string, any>} context
 * @returns {{ parts: StoryPart[], lost: Lost[] } | null} null without either
 */
export function storyParts(context) {
    if (typeof context?.story_string === 'string') return partsOfStoryString(withAnchors(context));
    if (!Array.isArray(context?.prompts) || !Array.isArray(context.prompt_order)) return null;
    const order = context.prompt_order.find((/** @type {any} */ entry) => Array.isArray(entry?.order))?.order ?? context.prompt_order;
    /** @type {StoryPart[]} */
    const parts = [];
    for (const { identifier, enabled } of order) {
        const prompt = context.prompts.find((/** @type {any} */ each) => each?.identifier === identifier);
        if (!enabled || !prompt) continue;
        const last = parts.at(-1);
        if (prompt.marker) {
            const place = placeOfFormer(identifier);
            if (!parts.some(part => part.place === place)) parts.push({ place, prefix: prompt.prefix ?? '', suffix: prompt.suffix ?? '' });
        } else if (last && last.place !== null && typeof prompt.when?.empty === 'string' && placeOfFormer(prompt.when.empty) === last.place) {
            last.otherwise = prompt.content ?? '';
        } else {
            parts.push({ place: null, text: prompt.content ?? '' });
        }
    }
    return { parts, lost: [] };
}

/**
 * @param {string} where
 * @param {Lost[]} lost
 * @returns {string[]}
 */
export function storyWarnings(where, lost) {
    return lost.map(({ part, renderedNothing, changed }) => {
        if (changed) return `${where}: ${part}`;
        return renderedNothing ? `${where}: dropped ${part}: renders nothing` : `${where}: cannot convert ${part} to the prompt layout; dropped`;
    });
}
