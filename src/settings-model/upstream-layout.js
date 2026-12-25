import { DEFAULT_ORDER, EXAMPLES, HISTORY, LAYOUT_PLACES, isOn, isOverridable, isPlace } from '@st/settings/prompt-layout';
import { keyOf } from '@st/protocol/text';
import { canonicalStringify } from '../../public/scripts/hash-utils.js';
import { PROMPT_LAYOUT } from '../../public/scripts/settings.js';
import { FIELD_OF_PLACE, placeOfField, storyParts } from './story-string.js';

// Upstream has one prompt list for chat completion (`prompts`, `prompt_order`, `wi_format`) and a story string for text
// completion; here both are the layout (`prompt/layout`), and it is written back as either.

/** @typedef {import('@st/settings/prompt-layout').LayoutSection} LayoutSection */
/** @typedef {import('@st/settings/prompt-layout').LayoutRole} LayoutRole */
/** @typedef {import('./story-string.js').StoryPart} StoryPart */

/** @type {readonly LayoutSection[]} */
const DEFAULT_LAYOUT = PROMPT_LAYOUT.schema.default;
const DEFAULTS = new Map(DEFAULT_LAYOUT.map(section => [section.id, section]));

const NOTES_BEFORE = 'extension_prompts_before';
const NOTES_AFTER = 'extension_prompts_after';
const PLAIN = '{{content}}';

/** Prompt identifiers, upstream -> ours. */
const PLACE_OF_ID = Object.freeze({
    main: 'system_prompt', nsfw: 'auxiliary_prompt', jailbreak: 'post_history_instructions',
    enhanceDefinitions: 'enhance_definitions', charDescription: 'char_description', charPersonality: 'char_personality',
    personaDescription: 'persona_description', worldInfoBefore: 'world_info_before', worldInfoAfter: 'world_info_after',
    dialogueExamples: EXAMPLES, chatHistory: HISTORY,
});
/** @type {Readonly<Record<string, string>>} */
const ID_OF_PLACE = Object.freeze(Object.fromEntries(Object.entries(PLACE_OF_ID).map(([upstream, ours]) => [ours, upstream])));
const ourId = (/** @type {string} */ id) => (Object.hasOwn(PLACE_OF_ID, id) ? PLACE_OF_ID[/** @type {keyof typeof PLACE_OF_ID} */ (id)] : id);

/** Upstream's names of the built-in prompts. */
const UPSTREAM_NAMES = Object.freeze({
    system_prompt: 'Main Prompt', auxiliary_prompt: 'Auxiliary Prompt', chat_examples: 'Chat Examples',
    post_history_instructions: 'Post-History Instructions', chat_history: 'Chat History', world_info_after: 'World Info (after)',
    world_info_before: 'World Info (before)', enhance_definitions: 'Enhance Definitions', char_description: 'Char Description',
    char_personality: 'Char Personality', scenario: 'Scenario', persona_description: 'Persona Description',
});
/** `character_id` of the only order upstream reads. */
const UPSTREAM_ORDER = 100001;
const UPSTREAM_DEPTH = 4;
/** @type {readonly LayoutRole[]} by upstream's number */
const ROLES = Object.freeze(['system', 'user', 'assistant']);

const same = (/** @type {unknown} */ a, /** @type {unknown} */ b) => canonicalStringify(a) === canonicalStringify(b);

/** @param {readonly LayoutSection[]} layout */
export const isDefaultLayout = layout => same(layout, DEFAULT_LAYOUT);

/**
 * `layout` with the places it lacks, switched off where the default has them.
 * @param {LayoutSection[]} layout
 * @returns {LayoutSection[]}
 */
function withAllPlaces(layout) {
    const out = [...layout];
    const ids = DEFAULT_LAYOUT.map(section => section.id).filter(isPlace);
    ids.forEach((id, i) => {
        if (out.some(section => section.id === id)) return;
        const before = ids.slice(0, i).findLast(each => out.some(section => section.id === each && section.parent === undefined));
        const at = before === undefined ? 0 : out.findIndex(section => section.id === before) + 1;
        out.splice(at, 0, { id, enabled: false });
    });
    return out;
}

/**
 * @param {string} id ours
 * @param {boolean} enabled
 * @param {Record<string, any>} prompt upstream's
 * @param {string | undefined} loreFormat
 * @returns {LayoutSection}
 */
function sectionOfPrompt(id, enabled, prompt, loreFormat) {
    /** @type {Record<string, unknown>} */
    const section = { id };
    if (!isPlace(id)) {
        section.name = DEFAULTS.get(id)?.name ?? (String(prompt.name ?? '') || id);
        section.text = typeof prompt.content === 'string' ? prompt.content : DEFAULTS.get(id)?.text ?? '';
    }
    if (id !== HISTORY && id !== EXAMPLES) {
        if (prompt.role === 'user' || prompt.role === 'assistant') section.role = prompt.role;
        if (Number(prompt.injection_position) === 1 || prompt.injection_position === 'absolute') {
            const depth = Number(prompt.injection_depth ?? UPSTREAM_DEPTH);
            section.parent = HISTORY;
            section.at = { fromEnd: Number.isFinite(depth) ? Math.max(0, Math.trunc(depth)) : UPSTREAM_DEPTH };
            const order = Number(prompt.injection_order ?? DEFAULT_ORDER);
            if (Number.isFinite(order) && order !== DEFAULT_ORDER) section.order = order;
        }
        if (Array.isArray(prompt.injection_trigger) && prompt.injection_trigger.length > 0) section.when = { types: prompt.injection_trigger.map(String) };
        if (prompt.forbid_overrides === true && isOverridable(id)) section.noOverride = true;
    }
    if (loreFormat !== undefined && (id === 'world_info_before' || id === 'world_info_after')) section.format = loreFormat;
    if (!enabled) section.enabled = false;
    return /** @type {any} */ (section);
}

/** Text around the entries, upstream's `{0}` or this app's former `{{worldInfo}}` being them. @param {unknown} format */
function loreFormatOf(format) {
    if (typeof format !== 'string' || format.trim() === '') return undefined;
    const ours = format.replace(/\{0\}|\{\{\s*worldInfo\s*\}\}/gi, PLAIN);
    return ours === PLAIN ? undefined : ours;
}

/**
 * What upstream sends last, in this order, when its prompt order doesn't list it; listed and switched off, it isn't
 * sent (`preparePromptsForChatCompletion` and `populateChatCompletion` in upstream's openai.js).
 */
const SENT_UNLISTED = Object.freeze(['world_info_before', 'world_info_after', 'char_description', 'char_personality', 'scenario', 'persona_description']);

/** @param {unknown} promptOrder @returns {{ id: string, enabled: boolean }[]} by our ids */
function listedIn(promptOrder) {
    let order = Array.isArray(promptOrder) ? promptOrder : [];
    if (order.some(entry => entry && Object.hasOwn(entry, 'character_id'))) order = order.find(entry => String(entry?.character_id) === String(UPSTREAM_ORDER))?.order ?? [];
    return order.filter(entry => typeof entry?.identifier === 'string').map(entry => ({ id: ourId(entry.identifier), enabled: entry.enabled !== false }));
}

/** @param {{ id: string }[]} listed @returns {string[]} */
const unlistedIn = listed => (listed.length === 0 ? [] : SENT_UNLISTED.filter(id => !listed.some(entry => entry.id === id)));

/**
 * @param {{ prompt_order?: unknown }} file
 * @returns {import('./story-string.js').Lost[]} the places `layoutOfMessages` puts last because the file's order doesn't
 *   list them
 */
export const placesPutLast = ({ prompt_order: promptOrder }) => unlistedIn(listedIn(promptOrder))
    .map(id => ({ part: `${nameOf({ id })}: not in the prompt order, so it is sent last, as in SillyTavern`, renderedNothing: false, changed: true }));

/**
 * The layout of a chat completion preset or of upstream's chat completion settings. Prompts the order doesn't list are
 * kept, switched off, except SENT_UNLISTED. Notes get their places beside the system prompt, where upstream puts them.
 * @param {{ prompts?: unknown, prompt_order?: unknown, wi_format?: unknown }} file
 * @returns {LayoutSection[]}
 */
export function layoutOfMessages({ prompts, prompt_order: promptOrder, wi_format: wiFormat }) {
    /** @type {Map<string, Record<string, any>>} */
    const byId = new Map();
    for (const prompt of Array.isArray(prompts) ? prompts : []) if (typeof prompt?.identifier === 'string') byId.set(ourId(prompt.identifier), prompt);
    const listed = listedIn(promptOrder);
    const entries = listed.length > 0 ? listed : DEFAULT_LAYOUT.filter(({ id }) => id !== NOTES_BEFORE && id !== NOTES_AFTER).map(({ id, enabled }) => ({ id, enabled: enabled !== false }));

    const loreFormat = loreFormatOf(wiFormat);
    /** @type {LayoutSection[]} */
    const layout = [];
    const add = (/** @type {string} */ id, /** @type {boolean} */ enabled) => {
        if (layout.some(section => section.id === id) || !(byId.has(id) || DEFAULTS.has(id))) return;
        layout.push(sectionOfPrompt(id, enabled, byId.get(id) ?? {}, loreFormat));
    };
    for (const { id, enabled } of entries) add(id, enabled);
    // Upstream ignores the role and depth of a prompt its order doesn't list.
    layout.push(...unlistedIn(listed).map(id => sectionOfPrompt(id, true, {}, loreFormat)));
    for (const [id, prompt] of byId) if (!isPlace(id) && String(prompt.content ?? '').trim() !== '') add(id, false);

    const main = layout.findIndex(section => section.id === 'system_prompt');
    /** @type {Partial<LayoutSection>} */
    const beside = main === -1 || layout[main].parent === undefined ? {} : Object.fromEntries(['role', 'parent', 'at', 'order'].flatMap(key => {
        const value = layout[main][/** @type {keyof LayoutSection} */ (key)];
        return value === undefined ? [] : [[key, value]];
    }));
    if (main === -1) layout.unshift({ id: NOTES_BEFORE }, { id: 'system_prompt', enabled: false }, { id: NOTES_AFTER });
    else layout.splice(main, 1, { id: NOTES_BEFORE, ...beside }, layout[main], { id: NOTES_AFTER, ...beside });
    return withAllPlaces(layout);
}

/**
 * @param {LayoutSection} section
 * @returns {string} for people
 */
const nameOf = section => (isPlace(section.id) ? keyOf(LAYOUT_PLACES[section.id]) : section.name || section.id);

/**
 * Inverse of `layoutOfMessages`, in upstream's encoding. Places the layout lacks are listed as switched off, since
 * upstream sends some that aren't listed.
 * @param {readonly LayoutSection[]} given
 * @returns {{ file: { prompts: Record<string, unknown>[], prompt_order: unknown[], wi_format: string }, lost: string[] }} `lost`:
 *   what upstream's list can't say, for people
 */
export function messagesOfLayout(given) {
    const layout = withAllPlaces([...given]);
    /** @type {string[]} */
    const lost = [];
    /** @type {{ identifier: string, enabled: boolean }[]} */
    const order = [];
    /** @type {Record<string, unknown>[]} */
    const prompts = [];
    /** @type {string | undefined} */
    let wiFormat;
    const ids = layout.map(section => section.id);
    const main = ids.indexOf('system_prompt');
    if (ids.indexOf(NOTES_BEFORE) !== main - 1 || ids.indexOf(NOTES_AFTER) !== main + 1) lost.push('where notes go: beside the system prompt');
    const isRoot = (/** @type {LayoutSection} */ { parent }) => parent === undefined || parent === HISTORY;
    /** @type {(root: LayoutSection, section?: LayoutSection) => { section: LayoutSection, root: LayoutSection }[]} */
    const withParts = (root, section = root) => [{ section, root }, ...(section.id === HISTORY ? [] : layout.filter(each => each.parent === section.id).flatMap(each => withParts(root, each)))];
    for (const { section, root } of layout.filter(isRoot).flatMap(each => withParts(each))) {
        const { id, parent } = section;
        if (id === NOTES_BEFORE || id === NOTES_AFTER) {
            if (section.enabled === false) lost.push(`${nameOf(section)}: can’t be switched off`);
            if (section.format !== undefined) lost.push(`${nameOf(section)}: the text around it`);
            continue;
        }
        const isLore = id === 'world_info_before' || id === 'world_info_after';
        if (parent !== undefined && parent !== HISTORY) lost.push(`${nameOf(section)}: is sent on its own, not as a part of ${nameOf(layout.find(each => each.id === parent) ?? { id: parent })}`);
        if (section.when && !('types' in section.when)) lost.push(`${nameOf(section)}: when it is sent`);
        if (section.format !== undefined && !isLore) lost.push(`${nameOf(section)}: the text around it`);
        if (isLore && isOn(layout, section)) {
            const format = section.format ?? PLAIN;
            if (wiFormat !== undefined && wiFormat !== format) lost.push(`${nameOf(section)}: the text around it, other than for the lorebook entries before it`);
            else wiFormat = format;
        }
        const identifier = ID_OF_PLACE[id] ?? id;
        const isGroup = !isPlace(id) && (section.text ?? '') === '' && layout.some(each => each.parent === id);
        if (isGroup) continue;
        order.push({ identifier, enabled: isOn(layout, section) });
        const builtIn = Object.hasOwn(UPSTREAM_NAMES, id);
        const marker = isPlace(id) && !isOverridable(id);
        prompts.push({
            identifier, name: builtIn ? UPSTREAM_NAMES[/** @type {keyof typeof UPSTREAM_NAMES} */ (id)] : section.name ?? id,
            system_prompt: builtIn, marker,
            ...(id === HISTORY || id === EXAMPLES ? {} : {
                role: root.role ?? 'system',
                ...(isPlace(id) ? {} : { content: section.text ?? '' }),
                injection_position: root.parent === HISTORY ? 1 : 0, injection_depth: root.at?.fromEnd ?? UPSTREAM_DEPTH, injection_order: root.order ?? DEFAULT_ORDER,
                injection_trigger: section.when && 'types' in section.when ? [...section.when.types] : [],
                forbid_overrides: section.noOverride === true,
            }),
        });
    }
    return {
        file: { prompts, prompt_order: [{ character_id: UPSTREAM_ORDER, order }], wi_format: (wiFormat ?? PLAIN).replaceAll(PLAIN, '{0}') },
        lost,
    };
}

/**
 * Upstream's story strings of which nobody chose the order of parts: the default of its settings, and the one nearly
 * all of its templates have, with and without labels.
 */
const STOCK_STORIES = (() => {
    const lines = (/** @type {[string, string][]} */ ...fields) => fields.map(([field, label]) => `{{#if ${field}}}${label}{{${field}}}\n{{/if}}`).join('');
    const PERSONALITY = '{{char}}\'s personality: ';
    const template = (/** @type {string} */ personality, /** @type {string} */ scenario) => lines(['anchorBefore', ''], ['system', ''], ['wiBefore', ''], ['description', ''],
        ['personality', personality], ['scenario', scenario], ['wiAfter', ''], ['persona', ''], ['anchorAfter', '']);
    const settings = lines(['system', ''], ['description', ''], ['personality', PERSONALITY], ['scenario', 'Scenario: '], ['persona', '']);
    return [template('', ''), template(PERSONALITY, 'Scenario: '), settings, { story_string: settings }];
})().map(story => (typeof story === 'string' ? { story_string: story, story_string_position: 0 } : story));
/** @type {string[] | null} */
let stockLayouts = null;

/**
 * The layout of a context template or of upstream's context settings: of its story string, or of the lists this app
 * kept in its place. Examples, messages and what follows them come after it, as upstream sends them.
 * @param {Record<string, any>} context
 * @returns {{ layout: LayoutSection[] | null, lost: import('./story-string.js').Lost[] }} `layout`: null if it has no
 *   story string, or one nobody chose
 */
export function layoutOfContext(context) {
    const { layout, lost } = layoutOfStory(context);
    if (layout === null) return { layout, lost };
    stockLayouts ??= STOCK_STORIES.map(stock => canonicalStringify(layoutOfStory(stock).layout));
    return stockLayouts.includes(canonicalStringify(layout)) ? { layout: null, lost } : { layout, lost };
}

/**
 * @param {Record<string, any>} context
 * @returns {{ layout: LayoutSection[] | null, lost: import('./story-string.js').Lost[] }}
 */
function layoutOfStory(context) {
    const read = storyParts(context);
    if (read === null) return { layout: null, lost: [] };
    const { lines, lost } = linesOfStory(read.parts);
    lost.unshift(...read.lost);

    let texts = 0;
    const text = (/** @type {string} */ content, /** @type {LayoutSection['when']} */ when) => {
        texts++;
        return { id: `story_text_${texts}`, name: `Text ${texts}`, text: content, ...(when ? { when } : {}) };
    };
    /** @type {LayoutSection[]} */
    const story = lines.flatMap(({ place, head, tail, otherwise }) => {
        if (place === null) return [text(head)];
        const rest = otherwise === undefined || otherwise === '' ? [] : [text(otherwise, { empty: place })];
        if (place !== EXAMPLES) return [{ id: place, ...(head + tail === '' ? {} : { format: `${head}${PLAIN}${tail}` }) }, ...rest];
        const around = (/** @type {string} */ content) => (content.trim() === '' ? [] : [text(content, { not: { empty: EXAMPLES } })]);
        return [...around(head), { id: EXAMPLES }, ...around(tail), ...rest];
    });

    const inChat = context.story_string_position === 1 || context.story_string_position === '1' || context.story_string_position === 'in_chat';
    /** @type {LayoutSection[]} */
    let layout = story;
    if (inChat) {
        const role = ROLES.includes(context.story_string_role) ? context.story_string_role : ROLES[Number(context.story_string_role ?? 0)] ?? 'system';
        const id = 'story_string';
        layout = [
            { id, name: 'Story string', parent: HISTORY, at: { fromEnd: Math.max(0, Math.trunc(Number(context.story_string_depth ?? 1)) || 0) }, ...(role === 'system' ? {} : { role }) },
            ...story.map(section => (section.id === EXAMPLES ? section : { ...section, parent: id })),
        ];
    }
    for (const id of [EXAMPLES, HISTORY, 'post_history_instructions']) if (!layout.some(section => section.id === id)) layout.push({ id });
    return { layout: withAllPlaces(layout), lost };
}

/**
 * A part of a story string on lines of its own, without the newline that ends it: `head` and `tail` are the text around
 * it, and `otherwise` is sent when it's empty. Text without a part has `place` null and is in `head`.
 * @typedef {{ place: string | null, head: string, tail: string, otherwise?: string }} StoryLine
 */

/**
 * Sections are sent on lines of their own, while a story string says where lines end. So the newline between two parts
 * is taken off, and what shares a line with a part joins that part.
 * @param {StoryPart[]} parts
 * @returns {{ lines: StoryLine[], lost: import('./story-string.js').Lost[] }}
 */
function linesOfStory(parts) {
    /** @type {import('./story-string.js').Lost[]} */
    const lost = [];
    const lose = (/** @type {string} */ part) => lost.push({ part, renderedNothing: false, changed: true });
    /** @type {StoryLine[]} */
    const lines = [];
    const endsLine = (/** @type {string} */ text) => text.endsWith('\n');
    const written = (/** @type {StoryLine} */ line) => (line.place === null ? JSON.stringify(line.head) : `{{${FIELD_OF_PLACE[line.place]}}}`);
    /** Ends `line` where `next` starts, or where the story string ends. */
    const end = (/** @type {StoryLine} */ line) => {
        const last = line.place === null ? line.head : line.tail;
        const ends = [last, ...(line.otherwise === undefined ? [] : [line.otherwise])].map(endsLine);
        if (!ends.some(Boolean)) return false;
        const cut = (/** @type {string} */ text) => (endsLine(text) ? text.slice(0, -1) : text);
        if (line.place === null) line.head = cut(line.head);
        else line.tail = cut(line.tail);
        if (line.otherwise !== undefined) line.otherwise = cut(line.otherwise);
        return true;
    };

    for (const part of parts) {
        /** @type {StoryLine} */
        const next = part.place === null ? { place: null, head: part.text, tail: '' } : { place: part.place, head: part.prefix, tail: part.suffix, ...(part.otherwise === undefined ? {} : { otherwise: part.otherwise }) };
        const line = lines.at(-1);
        if (line === undefined || end(line)) {
            lines.push(next);
        } else if (next.head.startsWith('\n') && (next.otherwise === undefined || next.otherwise.startsWith('\n'))) {
            next.head = next.head.slice(1);
            if (next.otherwise !== undefined) next.otherwise = next.otherwise.slice(1);
            lines.push(next);
        } else if (next.place === null) {
            const newline = next.head.indexOf('\n');
            const shared = newline === -1 ? next.head : next.head.slice(0, newline);
            if (shared.trim() !== '') lose(`${JSON.stringify(shared)}: only sent with ${written(line)}, whose line it is on`);
            line.tail += shared;
            if (line.otherwise !== undefined) line.otherwise += shared;
            if (newline !== -1) lines.push({ ...next, head: next.head.slice(newline + 1) });
        } else if (line.place === null) {
            const newline = line.head.lastIndexOf('\n');
            const shared = line.head.slice(newline + 1);
            if (shared.trim() !== '') lose(`${JSON.stringify(shared)}: only sent with ${written(next)}, whose line it is on`);
            next.head = shared + next.head;
            if (next.otherwise !== undefined) next.otherwise = shared + next.otherwise;
            if (newline === -1) lines.pop();
            else line.head = line.head.slice(0, newline);
            lines.push(next);
        } else {
            lose(`${written(line)} and ${written(next)}: on lines of their own`);
            lines.push(next);
        }
    }
    const last = lines.at(-1);
    if (last) end(last);

    // Empty lines go to the part after them.
    /** @type {StoryLine[]} */
    const out = [];
    let empty = '';
    for (const line of lines) {
        if (line.place === null && line.head.trim() === '') {
            empty += `${line.head.replace(/[^\n]/g, '')}\n`;
            continue;
        }
        if (out.length > 0) line.head = empty + line.head;
        empty = '';
        out.push(line);
    }
    return { lines: out, lost };
}

/**
 * The layout as upstream's story string: what comes before the messages, or a group among them that holds places.
 * @param {readonly LayoutSection[]} layout
 * @returns {{ file: { story_string: string, story_string_position: number, story_string_depth: number, story_string_role: number }, lost: string[] }}
 */
export function storyOfLayout(layout) {
    /** @type {string[]} */
    const lost = [];
    const on = layout.filter(section => isOn(layout, section));
    const within = (/** @type {string | undefined} */ parent) => on.filter(section => section.parent === parent);
    const top = within(undefined);
    const history = top.findIndex(section => section.id === HISTORY);
    const before = (history === -1 ? top : top.slice(0, history)).filter(section => section.id !== EXAMPLES);
    const group = before.some(section => isPlace(section.id)) ? undefined : within(HISTORY).find(section => within(section.id).some(child => isPlace(child.id)));

    const written = (/** @type {LayoutSection} */ section) => {
        const { id, when } = section;
        if (section.role !== undefined && section.role !== 'system') lost.push(`${nameOf(section)}: its role`);
        if (section.noOverride) lost.push(`${nameOf(section)}: that the character can’t replace it`);
        const children = within(id);
        lost.push(...children.map(child => `${nameOf(child)}: that it is a part of ${nameOf(section)}`));
        const inside = children.map(written).join('');
        const [head, tail = ''] = (section.format ?? PLAIN).split(PLAIN);
        if (isPlace(id)) {
            if (when) lost.push(`${nameOf(section)}: when it is sent`);
            const field = FIELD_OF_PLACE[id];
            if (field === undefined) {
                lost.push(nameOf(section));
                return inside;
            }
            return `{{#if ${field}}}${head}{{${field}}}${tail}\n{{/if}}${inside}`;
        }
        const own = section.text ?? '';
        if (own === '' && inside === '') return '';
        if (own === '' && head + tail !== '') lost.push(`${nameOf(section)}: that the text around it is only sent with what it holds`);
        const text = inside === '' ? `${head}${own}${tail}\n` : `${head}${own === '' ? '' : `${own}\n`}${inside}${tail === '' ? '' : `${tail}\n`}`;
        if (!when) return text;
        const other = 'empty' in when ? when.empty : 'not' in when && 'empty' in when.not ? when.not.empty : undefined;
        if (other !== undefined && placeOfField(FIELD_OF_PLACE[other] ?? '') !== undefined) return 'empty' in when ? `{{#if ${FIELD_OF_PLACE[other]}}}{{else}}${text}{{/if}}` : `{{#if ${FIELD_OF_PLACE[other]}}}${text}{{/if}}`;
        lost.push(`${nameOf(section)}: when it is sent`);
        return text;
    };
    const story = (group ? within(group.id) : before).map(written).join('');
    const after = history === -1 ? [] : top.slice(history + 1);
    for (const section of [...after.filter(({ id }) => id !== 'post_history_instructions'), ...within(HISTORY).filter(section => section !== group)]) lost.push(nameOf(section));
    if (group) lost.push(...before.map(nameOf));
    if (!top.some(({ id }) => id === EXAMPLES)) lost.push('Example messages: that they aren’t sent');
    return {
        file: { story_string: `${story}{{trim}}`, story_string_position: group ? 1 : 0, story_string_depth: group?.at?.fromEnd ?? 1, story_string_role: Math.max(0, ROLES.indexOf(group?.role ?? 'system')) },
        lost,
    };
}
