import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { write as writeCardIntoPng } from '../character-card-parser.js';
import { worldInfoGlobalsOf } from '../../public/scripts/world-info-globals.js';
import { testTmpdir } from '../../tests/util/temp-run-root.js';
import { contextWithStoryPrompts } from '../settings-model/story-string.js';
import { readDraft, writeDrafts } from '../settings-model/model-store.js';
import { draft } from '../settings-model/entity-draft.js';
import { restoreConversions } from '../settings-model/story-string-restore.js';
import { TYPE } from '../library-codes.js';
import { convertTemplatesAsBeforeConditions } from '../../tests/util/legacy-story-strings.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { buildTextCompletionPrompt } = await import('./text-prompt.js');
const stores = await import('../user-stores.js');
const { loadEngine } = await import('../../engine/load.js');
const engineBinding = loadEngine().binding;
stores.setStoreEngine(() => engineBinding);
afterAll(() => stores.closeUserStores());

const presets = path.join(__dirname, '..', '..', 'default', 'content', 'presets');
const avatarPng = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'img', 'ai4.png'));

const root = fs.mkdtempSync(path.join(testTmpdir(), 'st-story-string-test-'));
/** @type {any} */
const directories = { characters: path.join(root, 'characters'), chats: path.join(root, 'chats'), root, files: path.join(root, 'user', 'files') };
for (const dir of [directories.characters, directories.chats, directories.files]) fs.mkdirSync(dir, { recursive: true });

const CARD_FIELDS = /** @type {const} */ ({
    description: 'Aria is a ranger. {{char}} guards the woods for {{user}}.',
    personality: 'brave',
    scenario: 'A misty dawn.',
    mes_example: '<START>\n{{user}}: Hi.\n{{char}}: Welcome.\n<START>\n{{user}}: Who?\n{{char}}: Aria.',
});

/** @type {Map<string, string>} */
const cards = new Map();

/**
 * @param {Record<string, boolean>} on
 * @returns {Promise<string>} the avatar of a card with the fields that are on
 */
async function cardWith(on) {
    const fields = Object.fromEntries(Object.entries(CARD_FIELDS).map(([field, text]) => [field, on[field] ? text : '']));
    const avatar = `${Object.keys(CARD_FIELDS).map(field => (on[field] ? 1 : 0)).join('')}.png`;
    if (cards.has(avatar)) return avatar;
    const shared = { name: 'Aria', first_mes: 'Hello there!', ...fields };
    const json = JSON.stringify({
        spec: 'chara_card_v2', spec_version: '2.0', ...shared,
        data: { ...shared, system_prompt: '', post_history_instructions: '', character_version: '', creator_notes: '', alternate_greetings: [], extensions: {} },
    });
    fs.writeFileSync(path.join(directories.characters, avatar), writeCardIntoPng(avatarPng, json));
    await (await stores.userStore(directories)).lib.writeCard(directories, avatar, json);
    cards.set(avatar, json);
    return avatar;
}

const FIELDS = ['system', 'description', 'personality', 'scenario', 'persona', 'wiBefore', 'wiAfter', 'anchorBefore', 'anchorAfter', 'mes_example'];

/** Every field on, every field off, each one alone off, and each one alone on. */
const PRESENCE = [
    Object.fromEntries(FIELDS.map(field => [field, true])),
    Object.fromEntries(FIELDS.map(field => [field, false])),
    ...FIELDS.map(off => Object.fromEntries(FIELDS.map(field => [field, field !== off]))),
    ...FIELDS.map(on => Object.fromEntries(FIELDS.map(field => [field, field === on]))),
];

const chat = [
    { name: 'Aria', mes: 'Hello there!', is_user: false },
    { name: 'User', mes: 'Tell me about the woods.', is_user: true },
    { name: 'Aria', mes: 'They are old and quiet.', is_user: false },
    { name: 'User', mes: 'Any danger?', is_user: true },
];
const lore = (/** @type {number} */ position, /** @type {string} */ content) => ({ uid: content, world: 'w', key: ['x'], constant: true, content, order: 100, position });

/**
 * @param {Record<string, boolean>} on
 * @param {Record<string, any>} context
 * @param {Record<string, any> | null} instruct
 * @param {number} position
 * @returns {Promise<Record<string, any>>}
 */
async function inputFor(on, context, instruct, position) {
    /** @type {Record<string, any>} */
    const injects = {};
    if (on.anchorBefore) injects['ext-before'] = { value: 'Page before {{char}}.', position: 2, depth: 0, scan: false, role: 0 };
    if (on.anchorAfter) injects['ext-after'] = { value: 'Page after.', position: 0, depth: 0, scan: false, role: 0 };
    return {
        type: 'normal', name1: 'User', name2: 'Aria', directories, avatar: await cardWith(on), chat,
        chatMetadata: { script_injects: injects },
        thisMaxContext: 100000, countTokens: async (/** @type {string} */ text) => text.length,
        encodeTokens: (/** @type {string} */ text) => Array.from(text).map(c => /** @type {number} */ (c.codePointAt(0))),
        amountGen: 80, mainApi: 'textgenerationwebui', worldInfoRandom: () => 0.5, worldInfoGlobals: worldInfoGlobalsOf({}),
        worldInfoCandidates: [...(on.wiBefore ? [lore(0, 'Before char lore.')] : []), ...(on.wiAfter ? [lore(1, 'After char lore.')] : [])],
        hasCharacterOrGroup: true, settings: { type: 'ooba' }, model: 'm', isDryRun: true,
        sysPromptEnabled: on.system, sysPromptContent: 'You are {{char}}, talking to {{user}}.',
        personaDescription: on.persona ? '{{user}} is tall.' : '', personaDescriptionPosition: 0,
        contextSettings: { ...context, story_string_position: position }, chatStart: context.chat_start ?? '',
        storyStringPosition: position, storyStringDepth: context.story_string_depth ?? 1, storyStringRole: context.story_string_role ?? 0,
        isInstruct: Boolean(instruct), instructPreset: instruct ? { ...instruct, enabled: true } : {}, instructWrap: Boolean(instruct?.wrap),
    };
}

// Captured from the Handlebars story string renderer (src/prompt/text-prompt.js at e83579180), with each template's story
// string as shipped before it was converted, and upstream's DreamGen templates (story-string-upstream.json).
const golden = JSON.parse(fs.readFileSync(path.join(__dirname, 'story-string-golden.json'), 'utf8'));

/**
 * @param {string} name
 * @param {Record<string, any>} context a context template with its prompt list
 * @param {(Record<string, any> | null)[]} instructs
 */
async function assertGolden(name, context, instructs) {
    for (const instruct of instructs) {
        for (const position of [0, 1]) {
            for (const on of PRESENCE) {
                const input = await inputFor(on, context, instruct, position);
                const { combinedPrompt } = await buildTextCompletionPrompt({ ...input, prompts: context.prompts, promptOrder: context.prompt_order });
                const where = `${name}, instruct ${instruct?.name ?? 'off'}, position ${position}, on: ${FIELDS.filter(field => on[field]).join(' ') || 'none'}`;
                assert.equal(combinedPrompt, golden.prompts[golden.cases[where]], where);
            }
        }
    }
}

for (const file of fs.readdirSync(path.join(presets, 'context')).filter(file => file.endsWith('.json')).sort()) {
    test(`the ${file} context template renders what its story string rendered`, async () => {
        const context = JSON.parse(fs.readFileSync(path.join(presets, 'context', file), 'utf8'));
        const pairedPath = path.join(presets, 'instruct', file);
        const paired = fs.existsSync(pairedPath) ? JSON.parse(fs.readFileSync(pairedPath, 'utf8')) : null;
        await assertGolden(file, context, paired ? [null, paired] : [null]);
    });
}

const SHAPES = {
    'bare fields and names': 'Story of {{char}} and {{user}}.\n{{system}}\n{{description}}\n{{loreBefore}}{{loreAfter}}\n{{trim}}',
    'examples': '{{#if description}}{{description}}\n{{/if}}{{#if mesExamples}}Examples:\n{{mesExamples}}{{/if}}{{#if mesExamplesRaw}}Raw:\n{{mesExamplesRaw}}{{/if}}',
    'standalone lines and whitespace control': '{{#if system}}\n{{system}}\n{{/if}}\n{{#if personality}}  {{~personality~}}  \n{{/if}}{{! a comment }}\n  End.',
    'an outlet in the text': '{{#if description}}{{description}}\n{{/if}}Outlet: {{outlet::spot}}\n',
    'else branches': '{{#if scenario}}Scenario: {{scenario}}{{else}}No scenario for {{char}}.{{/if}}\n{{#if persona}}{{persona}}\n{{else}}\n{{user}} has no persona.\n{{/if}}{{#if wiBefore}}{{wiBefore}}{{else}}{{/if}}',
};

for (const [name, storyString] of Object.entries(SHAPES)) {
    test(`a story string of ${name} renders converted what it rendered`, async () => {
        const chatml = JSON.parse(fs.readFileSync(path.join(presets, 'instruct', 'ChatML.json'), 'utf8'));
        const { context, unconverted } = contextWithStoryPrompts({ story_string: storyString, story_string_position: 0, chat_start: '***', example_separator: '***' });
        assert.deepEqual(unconverted, []);
        await assertGolden(name, context, [null, chatml]);
    });
}

const UPSTREAM = JSON.parse(fs.readFileSync(path.join(__dirname, 'story-string-upstream.json'), 'utf8'));

for (const [name, { context: file, instruct }] of Object.entries(UPSTREAM)) {
    test(`upstream's ${name} context template renders converted what its story string rendered`, async () => {
        const { context, unconverted } = contextWithStoryPrompts(file);
        assert.deepEqual(unconverted, []);
        await assertGolden(name, context, [null, instruct]);
    });
}

test('a story string converted into a list without conditions, taken back from history and converted again, renders what it rendered', async () => {
    const chatml = JSON.parse(fs.readFileSync(path.join(presets, 'instruct', 'ChatML.json'), 'utf8'));
    /** @type {Record<string, { context: Record<string, any>, instructs: (Record<string, any> | null)[] }>} */
    const cases = {
        ...Object.fromEntries(Object.entries(UPSTREAM).map(([name, { context, instruct }]) => [name, { context, instructs: [null, instruct] }])),
        ...Object.fromEntries(Object.entries(SHAPES).map(([name, storyString]) => [name, {
            context: { story_string: storyString, story_string_position: 0, chat_start: '***', example_separator: '***' }, instructs: [null, chatml],
        }])),
    };
    const { lib } = await stores.userStore(directories);
    await writeDrafts(lib, Object.entries(cases).map(([name, { context }]) => draft(TYPE.template, `context:${name}`, { ...context })));
    await convertTemplatesAsBeforeConditions(lib);
    const restored = await restoreConversions(lib, 'golden', { write: true });
    const conditioned = (/** @type {string} */ name) => contextWithStoryPrompts(cases[name].context).context.prompts.some((/** @type {any} */ prompt) => prompt.when);
    assert.deepEqual(restored.map(r => [r.conversion.key, r.state]).sort(), Object.keys(cases).map(name => [`context:${name}`, conditioned(name) ? 'convert' : 'current']).sort());
    for (const [name, { instructs }] of Object.entries(cases)) {
        const template = /** @type {any} */ (await readDraft(lib, TYPE.template, `context:${name}`));
        await assertGolden(name, template.values, instructs);
    }
});
