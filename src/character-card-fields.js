import { baseChatReplace } from './name-substitution.js';
import { DEFINITIONS } from './present.js';

/**
 * @typedef {object} CharacterCardFields
 * @property {string} system
 * @property {string} jailbreak
 * @property {string} description
 * @property {string} personality
 * @property {string} scenario
 * @property {string} persona
 * @property {string} mesExamples
 * @property {string} charDepthPrompt
 * @property {number} charDepthPromptDepth
 * @property {number} charDepthPromptRole
 * @property {string} creatorNotes
 */

/**
 * @typedef {{ text: string, depth: number, role: number }} DepthPrompt
 * @typedef {object} Definitions what the present people's cards give a prompt
 * @property {CharacterCardFields} fields
 * @property {DepthPrompt[]} depthPrompts one per person whose definitions are joined; empty when only the speaker's are used
 * @property {{ character: Record<string, any> | null, extraBooks: string[], tagKeys: string[] }} speaker the speaker's
 *   world link, character book, extra books and tags
 */

const extension_prompt_roles = {
    SYSTEM: 0,
    USER: 1,
    ASSISTANT: 2,
};

const DEPTH_PROMPT_DEPTH_DEFAULT = 4;

/**
 * @param {string|number} [roleName]
 * @returns {number}
 */
function getExtensionPromptRoleByName(roleName) {
    if (typeof roleName === 'number' && Object.values(extension_prompt_roles).includes(roleName)) {
        return roleName;
    }
    switch (roleName) {
        case 'system':
            return extension_prompt_roles.SYSTEM;
        case 'user':
            return extension_prompt_roles.USER;
        case 'assistant':
            return extension_prompt_roles.ASSISTANT;
    }
    return extension_prompt_roles.SYSTEM;
}

const DEFINITION_KEYS = Object.freeze(['description', 'personality', 'scenario', 'mes_example', 'extensions.depth_prompt']);
const SPEAKER_KEYS = Object.freeze([...DEFINITION_KEYS, 'system_prompt', 'post_history_instructions', 'creator_notes']);

/**
 * @param {Record<string, any>} card
 * @param {import('./name-substitution.js').NameContext} names
 * @returns {DepthPrompt}
 */
function depthPromptOf(card, names) {
    const note = card.data?.extensions?.depth_prompt;
    return {
        text: baseChatReplace(note?.prompt?.trim(), names) || '',
        depth: note?.depth ?? DEPTH_PROMPT_DEPTH_DEFAULT,
        role: getExtensionPromptRoleByName(note?.role ?? 'system'),
    };
}

/**
 * @param {{ name: string, card: Record<string, any> }[]} people whose definitions are joined
 * @param {import('./present.js').ReplyRules['definitions']} joined
 * @param {Record<string, any>} chatMetadata
 * @param {import('./name-substitution.js').NameContext} macroContext
 */
function joinedCards(people, { prefix, suffix }, chatMetadata, macroContext) {
    const filled = (/** @type {string} */ value, /** @type {string} */ fieldName, /** @type {string} */ name) =>
        baseChatReplace(value.replace(/<FIELDNAME>/gi, fieldName), { ...macroContext, name2: name });
    const joined = (/** @type {string} */ fieldName, /** @type {string} */ key, /** @type {(text: string) => string} */ preprocess = text => text) => people
        .map(({ name, card }) => {
            const text = String(card[key] ?? '').trim();
            return text ? `${filled(prefix, fieldName, name)}${filled(preprocess(text), fieldName, name)}${filled(suffix, fieldName, name)}` : '';
        })
        .filter(Boolean)
        .join('\n');
    const override = (/** @type {unknown} */ text) => baseChatReplace(String(text || '').trim(), macroContext);
    return {
        description: joined('Description', 'description'),
        personality: joined('Personality', 'personality'),
        scenario: override(chatMetadata?.scenario) || joined('Scenario', 'scenario'),
        mesExamples: override(chatMetadata?.mes_example) || joined('Example Messages', 'mes_example', text => (text.startsWith('<START>') ? text : `<START>\n${text}`)),
    };
}

/**
 * Reads the definitions a reply by `present.speaker` is given, and no other card values.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {import('./present.js').Present} present
 * @param {import('./present.js').ReplyRules['definitions']} definitions
 * @param {object} [options]
 * @param {boolean} [options.preferCharacterPrompt]
 * @param {boolean} [options.preferCharacterJailbreak]
 * @param {string} [options.personaDescription]
 * @param {Record<string, any>} [options.chatMetadata]
 * @param {import('./name-substitution.js').NameContext} [options.macroContext]
 * @returns {Promise<Definitions>}
 */
export async function definitionsOf(lib, present, definitions, { preferCharacterPrompt = false, preferCharacterJailbreak = false, personaDescription, chatMetadata = {}, macroContext = {} } = {}) {
    const { speaker } = present;
    const names = { ...macroContext, name2: speaker?.name || undefined };
    const persona = baseChatReplace(personaDescription?.trim(), names);
    const [own] = speaker ? await lib.cardsWith([speaker.id], SPEAKER_KEYS, { lore: true }) : [null];
    if (!speaker || !own) {
        return {
            fields: {
                system: '', jailbreak: '', description: '', personality: '', scenario: '', mesExamples: '', creatorNotes: '', persona,
                charDepthPrompt: '', charDepthPromptDepth: DEPTH_PROMPT_DEPTH_DEFAULT, charDepthPromptRole: extension_prompt_roles.SYSTEM,
            },
            depthPrompts: [],
            speaker: { character: null, extraBooks: [], tagKeys: [] },
        };
    }

    const { card } = own;
    const isJoined = present.several && definitions.of !== DEFINITIONS.speaker;
    const others = isJoined ? present.people.filter(person => person.id !== speaker.id) : [];
    const cards = others.length ? await lib.cardsWith(others.map(person => person.id), DEFINITION_KEYS) : [];
    const cardOf = new Map(others.map((person, i) => [person.id, cards[i]?.card]));
    cardOf.set(speaker.id, card);
    const people = isJoined ? present.people.flatMap(person => {
        const theirs = cardOf.get(person.id);
        return theirs ? [{ ...person, card: theirs }] : [];
    }) : [];
    const heard = (/** @type {{ id: bigint, muted: boolean }} */ person) => !person.muted || person.id === speaker.id;

    const fill = (/** @type {unknown} */ text) => baseChatReplace(String(text || '').trim(), names);
    const definitionTexts = isJoined
        ? joinedCards(people.filter(person => definitions.of === DEFINITIONS.everyone || heard(person)), definitions, chatMetadata, macroContext)
        : {
            description: fill(card.description), personality: fill(card.personality),
            scenario: fill(chatMetadata?.scenario || card.scenario), mesExamples: fill(chatMetadata?.mes_example || card.mes_example),
        };
    const note = depthPromptOf(card, names);
    return {
        fields: {
            ...definitionTexts,
            system: preferCharacterPrompt ? fill(chatMetadata?.system_prompt || card.data?.system_prompt) : '',
            jailbreak: preferCharacterJailbreak ? fill(card.data?.post_history_instructions) : '',
            persona,
            charDepthPrompt: note.text, charDepthPromptDepth: note.depth, charDepthPromptRole: note.role,
            creatorNotes: fill(card.data?.creator_notes),
        },
        depthPrompts: people.filter(heard).map(person => depthPromptOf(person.card, { ...macroContext, name2: person.name })).filter(prompt => prompt.text),
        speaker: { character: card, extraBooks: own.extraBooks, tagKeys: own.tagKeys },
    };
}
