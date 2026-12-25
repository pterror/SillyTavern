import { EXAMPLES, DEFAULT_ORDER, HISTORY, LAYOUT_PLACES, isOn } from '@st/settings/prompt-layout';
import { withOriginal } from '../../public/scripts/name-macros.js';
import { settle } from './model.js';
import { extension_prompt_types, roleName } from './injections.js';

// Makes the sections of a prompt from the stored layout (`prompt/layout`), for every API alike. What an API needs
// differently is only how the sections are written: text-prompt.js as one text, chat-prompt.js as messages.

/** @typedef {import('./model.js').Section} Section */
/** @typedef {import('./model.js').Condition} Condition */
/** @typedef {import('./injections.js').PositionedEntry} PositionedEntry */
/** @typedef {import('@st/settings/prompt-layout').LayoutSection} LayoutSection */
/** @typedef {import('../prompt-itemization.js').PromptPartName} PromptPartName */

const ROLE_RANK = { assistant: 0, user: 1, system: 2 };
const PLAIN = '{{content}}';
const CONTENT = /\{\{\s*content\s*\}\}/gi;

/** Notes with an order among those beside the system prompt; other notes follow. `role` replaces the note's. */
const KNOWN_NOTES = [
    { key: '1_memory', part: 'summary' },
    { key: '2_floating_prompt', part: 'authors_note' },
    { key: '3_vectors', part: 'chat_vectors', role: /** @type {const} */ ('system') },
    { key: '4_vectors_data_bank', part: 'data_bank_vectors' },
    { key: 'chromadb', part: 'smart_context', role: /** @type {const} */ ('system') },
];

/** @type {Readonly<Record<string, PromptPartName>>} */
const PARTS = Object.freeze({
    system_prompt: 'system_prompt', world_info_before: 'world_info', world_info_after: 'world_info',
    char_description: 'description', char_personality: 'personality', scenario: 'scenario', persona_description: 'persona',
    auxiliary_prompt: 'auxiliary', post_history_instructions: 'post_history',
});

/** Id of the section built of the layout's section `id`; places of notes have one for each note instead. */
const sectionIdOf = (/** @type {string} */ id) => (id === HISTORY ? 'history' : id === EXAMPLES ? 'examples' : `place:${id}`);

/**
 * @typedef {object} LayoutContent
 * @property {{ enabled?: boolean, content?: string, post_history?: string }} [sysprompt]
 * @property {string} [cardSystemPrompt] the character's, if preferred to `sysprompt.content`, which `{{original}}` is
 * @property {string} [cardPostHistory] likewise for `sysprompt.post_history`
 * @property {string} [charDescription]
 * @property {string} [charPersonality]
 * @property {string} [scenario]
 * @property {string} [personaDescription] '' when it goes elsewhere than its place
 * @property {string[]} [worldInfoBefore]
 * @property {string[]} [worldInfoAfter]
 * @property {PositionedEntry[]} [entries]
 * @property {number} [messageCount]
 * @property {number} [exampleCount]
 */

/**
 * A top-level section with all it holds, itself first; or where the messages or the examples go.
 * @typedef {{ kind: 'section', sections: Section[] } | { kind: 'history' } | { kind: 'examples' }} Placed
 */

/**
 * @param {readonly LayoutSection[]} layout
 * @param {object} options
 * @param {string} [options.type] of generation
 * @param {(text: string) => string} options.substitute
 * @param {(depth: number) => number} [options.fromEnd] where among the messages something at a depth goes
 * @param {LayoutContent} options.content
 * @returns {{ placed: Placed[], inChat: Section[], leftOut: Section[] }} `inChat`: those under `history`, none
 *   without it. `leftOut`: what the layout has no place for or has switched off
 */
export function sectionsOfLayout(layout, { type, substitute, fromEnd = depth => depth, content }) {
    const generation = { type: String(type || 'normal').toLowerCase().trim() };
    const entries = content.entries ?? [];
    const enabled = Boolean(content.sysprompt?.enabled);
    /** @type {Map<string, LayoutSection[]>} */
    const childrenOf = new Map();
    for (const section of layout) if (section.parent !== undefined) childrenOf.set(section.parent, [...childrenOf.get(section.parent) ?? [], section]);

    const besideMain = (/** @type {number} */ position) => {
        const at = entries.filter(entry => entry.position === position);
        return [
            ...KNOWN_NOTES.flatMap(note => at.filter(entry => entry.key === note.key).map(entry => ({ entry, role: note.role ?? roleName(entry.role), part: note.part }))),
            ...at.filter(entry => !KNOWN_NOTES.some(note => note.key === entry.key)).map(entry => ({ entry, role: roleName(entry.role), part: 'extensions' })),
        ];
    };
    // On both sides, the first note is nearest the system prompt.
    /** @type {Record<string, ReturnType<typeof besideMain>>} */
    const notes = {
        extension_prompts_before: besideMain(extension_prompt_types.BEFORE_PROMPT).reverse(),
        extension_prompts_after: besideMain(extension_prompt_types.IN_PROMPT),
    };
    /** @type {Record<string, string[]>} */
    const lore = { world_info_before: content.worldInfoBefore ?? [], world_info_after: content.worldInfoAfter ?? [] };

    /**
     * @param {string | undefined} own
     * @param {string | undefined} card
     * @param {boolean} [noOverride]
     */
    const overridable = (own, card, noOverride) => {
        if (!enabled) return '';
        const text = substitute(own ?? '');
        return card && !noOverride ? withOriginal(substitute(card), text) : text;
    };
    /** @param {LayoutSection} section */
    const textOf = section => {
        switch (section.id) {
            case 'system_prompt': return overridable(content.sysprompt?.content, content.cardSystemPrompt, section.noOverride);
            case 'post_history_instructions': return overridable(content.sysprompt?.post_history, content.cardPostHistory, section.noOverride);
            case 'char_description': return substitute(content.charDescription ?? '');
            case 'char_personality': return substitute(content.charPersonality ?? '');
            case 'scenario': return substitute(content.scenario ?? '');
            case 'persona_description': return substitute(content.personaDescription ?? '');
            default: return substitute(section.text ?? '');
        }
    };
    const noteId = (/** @type {PositionedEntry} */ entry) => `note:${entry.key}`;

    /** @type {(condition: Condition) => Condition} */
    const resolved = condition => {
        if ('empty' in condition) {
            const held = notes[condition.empty];
            return held ? { all: held.map(({ entry }) => ({ empty: noteId(entry) })) } : { empty: sectionIdOf(condition.empty) };
        }
        if ('not' in condition) return { not: resolved(condition.not) };
        if ('all' in condition) return { all: condition.all.map(resolved) };
        if ('any' in condition) return { any: condition.any.map(resolved) };
        return condition;
    };

    /**
     * The sections made of one of the layout's: one, or for a place of notes one for each note.
     * @param {LayoutSection} section
     * @returns {Section[][]} each with all it holds, itself first; none without content
     */
    const built = section => {
        if (section.enabled === false) return [];
        const settled = section.when ? settle(/** @type {Condition} */ (section.when), generation) : true;
        if (settled === false) return [];
        const when = settled === true ? undefined : resolved(settled);
        const format = section.format?.trim() ? substitute(section.format) : PLAIN;
        const compose = format === PLAIN ? undefined
            : (/** @type {{ inner: string }} */ { inner }) => (inner === '' ? '' : format.replace(CONTENT, () => inner));
        if (Object.hasOwn(notes, section.id)) {
            return notes[section.id].map(({ entry, role, part }) => {
                const id = noteId(entry);
                return [
                    { id, role, part, compose, when, skipEmpty: true, squash: true },
                    { ...entry.root, parent: id, part: entry.root.part === 'extensions' ? part : entry.root.part },
                    ...entry.children,
                ];
            });
        }
        const id = sectionIdOf(section.id);
        const part = PARTS[section.id] ?? 'other_prompts';
        const inside = (childrenOf.get(section.id) ?? []).flatMap(built)
            .flatMap(([root, ...rest], order) => [{ ...root, parent: id, at: /** @type {const} */ ({ last: true }), order }, ...rest]);
        /** @type {Section} */
        const base = { id, role: section.role ?? 'system', part, compose, when, join: '\n', squash: true };
        if (Object.hasOwn(lore, section.id)) {
            const texts = lore[section.id].map((text, order) => ({ id: `${id}:${order}`, parent: id, at: /** @type {const} */ ({ first: true }), order, text: substitute(text), part }));
            return texts.length + inside.length === 0 ? [] : [[base, ...texts, ...inside]];
        }
        const text = textOf(section);
        return text === '' && inside.length === 0 ? [] : [[{ ...base, text, skipEmpty: true }, ...inside]];
    };

    /** @type {Placed[]} */
    const placed = layout.filter(section => section.parent === undefined && section.enabled !== false).flatMap(/** @returns {Placed[]} */ section => {
        if (section.id === HISTORY) return [{ kind: 'history' }];
        if (section.id === EXAMPLES) return [{ kind: 'examples' }];
        return built(section).map(sections => ({ kind: 'section', sections }));
    });

    const chatEntries = entries.filter(entry => entry.position === extension_prompt_types.IN_CHAT && Number.isFinite(entry.depth));
    const inChat = placed.some(({ kind }) => kind === 'history')
        ? sectionsInChat((childrenOf.get(HISTORY) ?? []).map(section => ({ section, built: built(section) })), chatEntries, fromEnd)
        : [];

    const stand = (/** @type {number | undefined} */ count, /** @type {string} */ part) => Array.from({ length: count ?? 0 }, (_, i) => ({ id: `${part}:${i}`, text: part, part }));
    const heldBy = (/** @type {string} */ id) => {
        if (id === HISTORY) return [...stand(content.messageCount, 'chat_history'), ...chatEntries.flatMap(entry => [entry.root, ...entry.children])];
        if (id === EXAMPLES) return stand(content.exampleCount, 'examples');
        if (Object.hasOwn(notes, id)) return notes[id].flatMap(({ entry, part }) => [{ ...entry.root, part }, ...entry.children]);
        if (Object.hasOwn(lore, id)) return lore[id].map(text => ({ id, text, part: PARTS[id] }));
        return [{ id, text: textOf({ id }), part: PARTS[id] }];
    };
    /** @type {Section[]} */
    const leftOut = Object.keys(LAYOUT_PLACES).filter(id => !layout.some(section => section.id === id && isOn(layout, section))).flatMap(heldBy);
    if (!enabled) {
        leftOut.push(
            { id: 'system_prompt', text: content.cardSystemPrompt, part: PARTS.system_prompt },
            { id: 'post_history_instructions', text: content.cardPostHistory, part: PARTS.post_history_instructions },
        );
    }
    return { placed, inChat, leftOut };
}

/**
 * The layout's sections and the notes among the messages, those of one depth, order and role as one message.
 * @param {{ section: LayoutSection, built: Section[][] }[]} own
 * @param {PositionedEntry[]} entries
 * @param {(depth: number) => number} fromEnd
 * @returns {Section[]}
 */
function sectionsInChat(own, entries, fromEnd) {
    const items = own.flatMap(({ section, built }) => built.map(sections => ({
        depth: section.at?.fromEnd ?? 0, order: section.order ?? DEFAULT_ORDER, role: section.role ?? 'system', sections,
    })));
    /** @type {Section[]} */
    const out = [];
    for (const depth of new Set([...items, ...entries].map(item => item.depth))) {
        for (const order of new Set([DEFAULT_ORDER, ...items.filter(item => item.depth === depth).map(item => item.order)])) {
            for (const role of /** @type {const} */ (['system', 'user', 'assistant'])) {
                const mine = items.filter(item => item.depth === depth && item.order === order && item.role === role);
                const noted = order === DEFAULT_ORDER ? entries.filter(entry => entry.depth === depth && roleName(entry.role) === role) : [];
                if (!mine.length && !noted.length) continue;
                const id = `depth:${depth}:${order}:${role}`;
                out.push({
                    id, parent: 'history', at: { fromEnd: fromEnd(depth) }, order: -depth * 1e6 + order * 10 + ROLE_RANK[role],
                    role, join: '\n', skipEmpty: true, trimEach: true, part: 'injections', squash: true,
                });
                if (mine.length) {
                    out.push({ id: `${id}:prompts`, parent: id, order: 0, join: '\n', skipEmpty: true });
                    mine.forEach(({ sections: [root, ...rest] }, i) => out.push({ ...root, parent: `${id}:prompts`, order: i }, ...rest));
                }
                if (noted.length) {
                    out.push({ id: `${id}:table`, parent: id, order: 1, join: '\n', skipEmpty: true, trimEach: true });
                    for (const entry of noted) out.push({ ...entry.root, parent: `${id}:table` }, ...entry.children);
                }
            }
        }
    }
    return out;
}

/**
 * @param {Section[]} sections those not sent
 * @returns {import('../prompt-itemization.js').LeftOutPart[]} those with text, counted by part
 */
export function leftOutParts(sections) {
    /** @type {Map<PromptPartName, number>} */
    const counts = new Map();
    for (const { part, text } of sections) {
        if (typeof text !== 'string' || text.trim() === '') continue;
        const name = /** @type {PromptPartName} */ (part ?? 'other_prompts');
        counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts].map(([part, count]) => ({ part, count }));
}
