import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, test } from 'bun:test';

import { write as writeCard } from '../character-card-parser.js';
import { PROMPT_LAYOUT } from '../../public/scripts/settings.js';
import { layoutOfContext, layoutOfMessages, messagesOfLayout } from '../settings-model/upstream-layout.js';

// One scene, sent as messages and as one text. Every part is a mark such as @scenario@, so that the marks of a prompt
// say what was sent, how often and in which order.

const { resolveChatCompletionGenerationInput } = await import('../chat-completion-generation-input.js');
const { resolveTextCompletionGenerationInput } = await import('../text-completion-generation-input.js');
const { buildChatCompletionPrompt } = await import('./chat-prompt.js');
const { buildTextCompletionPrompt } = await import('./text-prompt.js');
const { importWorldInfoFromRaw } = await import('../endpoints/worldinfo.js');
const { writeAllSettings } = await import('../settings-store.js');
const { newSessionKey } = await import('../chat-engine.js');
const { convertedUser, writeLibraryCard, namedChat, replyAsked, treeOf } = await import('../../tests/converted-user.fixture.js');

/** @typedef {import('@st/settings/prompt-layout').LayoutSection} LayoutSection */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const user = await convertedUser('st-one-layout-test-');
globalThis.DATA_ROOT = user.dataRoot;
afterAll(() => user.close());

const image = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'img', 'ai4.png'));

/**
 * @param {string} name
 * @param {Record<string, any>} data
 * @returns {Promise<bigint>} its id
 */
async function writeCharacter(name, data) {
    const json = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name, data: { name, extensions: {}, ...data } });
    return writeLibraryCard(user, `${name}.png`, json, writeCard(image, json));
}

const lore = (/** @type {string} */ mark, /** @type {number} */ position, more = {}) => ({ key: ['x'], comment: mark, content: `@${mark}@`, constant: true, order: 10, position, ...more });

/** @type {LayoutSection[]} */
const DEFAULT = PROMPT_LAYOUT.schema.default;
/** Prompts of the user's own of every kind. @type {LayoutSection[]} */
const OWN = [
    { id: 'own', name: 'Own', text: '@own@', role: 'user' },
    { id: 'own_off', name: 'Off', text: '@off@', enabled: false },
    { id: 'own_deep', name: 'Deep', text: '@deep@', role: 'assistant', parent: 'chat_history', at: { fromEnd: 2 } },
    { id: 'own_early', name: 'Early', text: '@early@', parent: 'chat_history', at: { fromEnd: 1 }, order: 50 },
    { id: 'own_late', name: 'Late', text: '@late@', parent: 'chat_history', at: { fromEnd: 1 }, order: 200 },
    { id: 'own_swipe', name: 'Swipes', text: '@swipe@', when: { types: ['swipe'] } },
    { id: 'own_not_swipe', name: 'Others', text: '@other@', when: { not: { types: ['swipe'] } } },
    { id: 'group', name: 'Group', format: '@open@{{content}}@close@' },
    { id: 'in_group', name: 'In group', text: '@grouped@', parent: 'group' },
    { id: 'empty_group', name: 'Empty group', format: '@never@{{content}}' },
];
const PEOPLE = { avatar: 'Rex.png' };
/** @type {string[]} */
let nodes;
const session = newSessionKey();
/** @type {Record<string, any>} */
let settings;

beforeAll(async () => {
    const persona = await writeCharacter('Tester', { description: '@persona@' });
    await writeCharacter('Rex', {
        description: '@description@', personality: '@personality@', scenario: '@scenario@',
        mes_example: '<START>\n{{user}}: @ask@\n{{char}}: @answer@\n<START>\n{{user}}: @ask2@\n{{char}}: @answer2@',
        system_prompt: '@card-system@{{original}}', post_history_instructions: '{{original}}@card-final@',
        extensions: { depth_prompt: { prompt: '@card-note@', depth: 2, role: 'system' } },
    });
    const { book } = await importWorldInfoFromRaw(user.directories, 'Lore', JSON.stringify({
        entries: Object.fromEntries([
            lore('lore-before', 0), lore('lore-after', 1), lore('lore-note-top', 2), lore('lore-note-bottom', 3),
            lore('lore-deep', 4, { depth: 1, role: 0 }), lore('lore-last', 4, { depth: 0, role: 1 }),
        ].map((entry, uid) => [uid, { uid, ...entry }])),
    }));
    settings = {
        username: 'Tester', persona: String(persona), amount_gen: 100, max_context: 100000,
        world_info_settings: { world_info: { globalSelect: [String(book)], charLore: [] }, world_info_budget: 100 },
        oai_settings: { chat_completion_source: 'openai', openai_model: 'gpt-4o', openai_max_context: 100000, openai_max_tokens: 100 },
        textgenerationwebui_settings: { type: 'ooba', custom_model: 'a-model' },
    };
    nodes = await namedChat(user.store, PEOPLE, 'scene', [
        { name: 'Rex', is_user: false, mes: '@m1@', extra: {} },
        { name: 'Tester', is_user: true, mes: '@m2@', extra: {} },
        { name: 'Rex', is_user: false, mes: '@m3@', extra: {} },
        { name: 'Tester', is_user: true, mes: '@m4@', extra: {} },
        { name: 'Rex', is_user: false, mes: '@m5@', extra: {} },
    ], { session });
    await user.store.chats.hold({
        tree: await treeOf(user.store, PEOPLE), at: nodes[0], actor: { user: 'u', session },
        set: {
            'note:author': { text: '@note@', position: 'chat', depth: 1 },
            'note:before': { text: '@note-before@', position: 'before' },
            'note:after': { text: '@note-after@', position: 'after' },
            'note:as-user': { text: '@note-user@', position: 'chat', depth: 3, role: 'user' },
        },
    });
});

const marksIn = (/** @type {string} */ text) => [...text.matchAll(/@([a-z0-9-]+)@/g)].map(([, mark]) => mark);

/**
 * @param {LayoutSection[]} layout
 * @param {object} [options]
 * @param {string} [options.type]
 * @param {Record<string, any>} [options.powerUser]
 * @returns {Promise<{ messages: string[], text: string[] }>} the marks of the scene's prompt, sent either way
 */
async function sent(layout, { type = 'normal', powerUser = {} } = {}) {
    const connect = (/** @type {string} */ api) => writeAllSettings(user.directories, {
        ...settings, main_api: api, prompt_layout: layout,
        power_user: { prefer_character_prompt: true, prefer_character_jailbreak: true, sysprompt: { enabled: true, content: '@system@', post_history: '@final@' }, ...powerUser },
    });
    const { chat: chatContext, speaker } = await replyAsked(user, PEOPLE, { session });
    const count = async (/** @type {unknown} */ text) => JSON.stringify(text).length;
    const asked = { speaker, chatContext, type, isContinue: type === 'continue', isSwipe: type === 'swipe', isImpersonate: type === 'impersonate', nodeId: nodes[type === 'continue' || type === 'swipe' ? 4 : 3] };

    connect('openai');
    const { chat } = await buildChatCompletionPrompt(await resolveChatCompletionGenerationInput(user.directories, { ...asked, dryRun: true, countTokenAsyncFn: count }));
    const encodeTokens = (/** @type {string} */ text) => Array.from(text, char => /** @type {number} */ (char.codePointAt(0)));
    connect('textgenerationwebui');
    const { combinedPrompt } = await buildTextCompletionPrompt(await resolveTextCompletionGenerationInput(user.directories, { ...asked, countTokens: count, encodeTokens }));
    return { messages: marksIn((chat ?? []).map((/** @type {any} */ message) => message.content).join('\n')), text: marksIn(combinedPrompt) };
}

/**
 * @param {LayoutSection[]} layout
 * @param {string} expected marks
 * @param {Parameters<typeof sent>[1]} [options]
 */
async function sendsAlike(layout, expected, options) {
    const { messages, text } = await sent(layout, options);
    assert.deepEqual(messages, expected.trim().split(/\s+/), 'as messages');
    assert.deepEqual(text, messages, 'as one text');
}

const EXAMPLES = 'ask answer ask2 answer2';
const CARD = 'lore-before persona description personality scenario lore-after';
const MAIN = 'note-before card-system system note-after';
const NOTED = 'lore-note-top note lore-note-bottom';

test('the default layout', () => sendsAlike(DEFAULT, `
    ${MAIN} ${CARD} ${EXAMPLES}
    m1 note-user m2 card-note m3 ${NOTED} lore-deep m4 lore-last final card-final`));

test('prompts of the user\'s own: with a role, among the messages, for some replies, off, and in groups', async () => {
    const at = DEFAULT.findIndex(section => section.id === 'chat_examples');
    const layout = [...DEFAULT.slice(0, at), ...OWN, ...DEFAULT.slice(at)];
    const messages = (/** @type {string} */ before, /** @type {string} */ last) => `
        ${MAIN} ${CARD} own ${before} open grouped close ${EXAMPLES}
        m1 note-user m2 deep card-note m3 early ${NOTED} lore-deep late m4 ${last}`;
    await sendsAlike(layout, messages('other', 'lore-last final card-final'));
    await sendsAlike(layout, messages('other', 'lore-last final card-final'), { type: 'impersonate' });
    await sendsAlike(layout, messages('swipe', 'lore-last final card-final'), { type: 'swipe' });
});

test('the message a reply continues comes last', () => sendsAlike(DEFAULT, `
    ${MAIN} ${CARD} ${EXAMPLES}
    m1 m2 note-user m3 card-note m4 ${NOTED} lore-deep lore-last final card-final m5`, { type: 'continue' }));

test('the character\'s own prompts replace the user\'s only where that is wanted and allowed', async () => {
    const chat = `m1 note-user m2 card-note m3 ${NOTED} lore-deep m4 lore-last`;
    await sendsAlike(DEFAULT, `note-before system note-after ${CARD} ${EXAMPLES} ${chat} final`, { powerUser: { prefer_character_prompt: false, prefer_character_jailbreak: false } });
    await sendsAlike(DEFAULT, `note-before system note-after ${CARD} ${EXAMPLES} ${chat} final card-final`, { powerUser: { prefer_character_prompt: false } });
    await sendsAlike(DEFAULT.map(section => (section.id === 'system_prompt' ? { ...section, noOverride: true } : section)), `note-before system note-after ${CARD} ${EXAMPLES} ${chat} final card-final`);
    await sendsAlike(DEFAULT, `note-before note-after ${CARD} ${EXAMPLES} ${chat}`, { powerUser: { sysprompt: { enabled: false, content: '@system@', post_history: '@final@' } } });
});

test('places moved, left out, switched off and with text around them', async () => {
    /** @type {LayoutSection[]} */
    const layout = [
        { id: 'post_history_instructions' },
        { id: 'char_personality', format: '@around@{{content}}@after@' },
        { id: 'scenario', enabled: false },
        { id: 'if_scenario', name: 'With', text: '@with-scenario@', when: { not: { empty: 'scenario' } } },
        { id: 'unless_scenario', name: 'Without', text: '@without-scenario@', when: { empty: 'scenario' } },
        { id: 'if_notes', name: 'Notes', text: '@with-notes@', when: { not: { empty: 'extension_prompts_after' } } },
        { id: 'persona_description', parent: 'chat_history', at: { fromEnd: 3 } },
        { id: 'chat_history' },
        { id: 'char_description' },
        { id: 'world_info_before', format: '@lore@{{content}}' },
        { id: 'extension_prompts_after' },
        { id: 'chat_examples' },
        { id: 'system_prompt', role: 'user' },
    ];
    await sendsAlike(layout, `
        final card-final around personality after without-scenario with-notes
        m1 note-user persona m2 card-note m3 ${NOTED} lore-deep m4 lore-last
        description lore lore-before note-after ${EXAMPLES} card-system system`);
});

test('without the chat, nothing that goes among its messages is sent', () => sendsAlike(
    [...DEFAULT.filter(section => section.id !== 'chat_history'), ...OWN.filter(section => section.parent === 'chat_history')],
    `${MAIN} ${CARD} ${EXAMPLES} final card-final`,
));

test('examples can be left out', () => sendsAlike(DEFAULT, `
    ${MAIN} ${CARD}
    m1 note-user m2 card-note m3 ${NOTED} lore-deep m4 lore-last final card-final`, { powerUser: { strip_examples: true } }));

const STORY = { story_string: '{{#if system}}{{system}}\n{{/if}}@label@ {{description}}\n{{#if persona}}{{persona}}\n{{/if}}{{#if wiBefore}}{{wiBefore}}\n{{/if}}', story_string_position: 1, story_string_depth: 2, story_string_role: 0 };

test('a story string imported among the messages', () => sendsAlike(/** @type {LayoutSection[]} */ (layoutOfContext(STORY).layout), `
    ${EXAMPLES} m1 note-user m2 card-system system label description persona lore-before card-note m3 ${NOTED} lore-deep m4 lore-last final card-final`));

test('that story string stays among the messages in a chat completion preset, without its labels', () => {
    const story = /** @type {LayoutSection[]} */ (layoutOfContext(STORY).layout);
    return sendsAlike(layoutOfMessages(messagesOfLayout(story).file), `
        ${EXAMPLES} m1 note-user m2 note-before card-system system note-after description persona lore-before card-note m3 ${NOTED} lore-deep m4 lore-last final card-final`);
});
