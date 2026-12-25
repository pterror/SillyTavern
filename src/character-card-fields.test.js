import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { write as writeCard } from './character-card-parser.js';
import { test } from 'bun:test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { definitionsOf } = await import('./character-card-fields.js');
const { DEFINITIONS, presentAt } = await import('./present.js');

const { TYPE } = await import('./library-codes.js');
const { convertedUser, writeLibraryCard } = await import('../tests/converted-user.fixture.js');

const user = await convertedUser('st-character-card-fields-test-');
globalThis.DATA_ROOT = user.dataRoot;

const { lib } = user.store;
const idOf = async (/** @type {string} */ avatar) => /** @type {bigint} */ ((await lib.ids(TYPE.character, [avatar]))[0]);
/**
 * @param {string[]} avatars
 * @param {string[]} [muted]
 * @returns {Promise<import('./held.js').Point>}
 */
async function chatWith(avatars, muted = []) {
    const people = await Promise.all(avatars.map(async avatar => ({ character: await idOf(avatar), muted: muted.includes(avatar) })));
    return { tree: (await user.store.chats.start({ people, actor: { user: 'u', session: null } })).tree, at: null };
}
const definitions = async ({ avatar = null, point = null, of = DEFINITIONS.speaker, prefix = '', suffix = '', ...options }) => (
    definitionsOf(lib, await presentAt(lib, point ?? (avatar === null ? null : await chatWith([avatar])), { speaker: avatar === null ? null : await idOf(avatar) }), { of, prefix, suffix }, options));
const cardFields = async (options) => (await definitions(options)).fields;

const baseImage = fs.readFileSync(path.join(__dirname, '..', 'public', 'img', 'ai4.png'));

/**
 * @param {string} avatar
 * @param {object} overrides
 * @returns {Promise<string>}
 */
async function writeCharacter(avatar, overrides = {}) {
    const name = overrides.data?.name ?? overrides.name ?? avatar.replace(/\.png$/, '');
    const card = {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        name,
        description: '',
        personality: '',
        scenario: '',
        first_mes: '',
        mes_example: '',
        avatar,
        data: {
            name,
            description: '',
            personality: '',
            scenario: '',
            first_mes: '',
            mes_example: '',
            system_prompt: '',
            post_history_instructions: '',
            character_version: '',
            creator_notes: '',
            alternate_greetings: [],
            extensions: {},
        },
        ...overrides,
    };
    if (!Object.prototype.hasOwnProperty.call(overrides, 'data')) {
        for (const key of ['description', 'personality', 'scenario', 'first_mes', 'mes_example']) {
            if (Object.prototype.hasOwnProperty.call(overrides, key)) {
                card.data[key] = overrides[key];
            }
        }
    }
    const cardJson = JSON.stringify(card);
    const buffer = writeCard(baseImage, cardJson);
    await writeLibraryCard(user, avatar, cardJson, buffer);
    return avatar;
}

async function run() {
    {
        const avatar = await writeCharacter('Alicia.png', {
            description: 'Alice is {{char}}.',
            personality: 'Cheerful',
            scenario: 'A cozy cafe',
            mes_example: '<START>\n{{char}}: Hi!',
            first_mes: 'Hello, {{char}} here!',
            data: {
                name: 'Alice',
                description: 'Alice is {{char}}.',
                personality: 'Cheerful',
                scenario: 'A cozy cafe',
                first_mes: 'Hello, {{char}} here!',
                mes_example: '<START>\n{{char}}: Hi!',
                system_prompt: 'You are {{char}}.',
                post_history_instructions: 'Stay in character as {{char}}.',
                character_version: '1.2',
                creator_notes: 'Notes about {{char}}.',
                alternate_greetings: ['Greeting one from {{char}}', 'Greeting two from {{char}}'],
                extensions: { depth_prompt: { prompt: 'Depth note for {{char}}' } },
            },
        });

        const fields = await cardFields({
            avatar,
            preferCharacterPrompt: true,
            preferCharacterJailbreak: true,
            personaDescription: 'A curious {{user}}',
        });

        assert.equal(fields.system, 'You are Alice.', 'system resolves and macro-substitutes when preferCharacterPrompt is true');
        assert.equal(fields.jailbreak, 'Stay in character as Alice.');
        assert.equal(fields.description, 'Alice is Alice.');
        assert.equal(fields.personality, 'Cheerful');
        assert.equal(fields.scenario, 'A cozy cafe');
        assert.equal(fields.mesExamples, '<START>\nAlice: Hi!');
        assert.equal(fields.charDepthPrompt, 'Depth note for Alice');
        assert.equal(fields.charDepthPromptDepth, 4);
        assert.equal(fields.charDepthPromptRole, 0);
        assert.equal(fields.creatorNotes, 'Notes about Alice.');
        assert.equal(fields.persona, 'A curious ');
    }

    {
        const avatar = await writeCharacter('Bobby.png', {
            data: {
                name: 'Bob',
                system_prompt: 'You are Bob.',
                post_history_instructions: 'Stay Bob.',
            },
        });
        const fields = await cardFields({
            avatar,
            preferCharacterPrompt: false,
            preferCharacterJailbreak: false,
        });
        assert.equal(fields.system, '');
        assert.equal(fields.jailbreak, '');
    }

    {
        const avatar = await writeCharacter('Carol.png', {
            scenario: 'Carol\'s own scenario',
            mes_example: '<START>\nCarol\'s own example',
            data: { name: 'Carol' },
        });
        const fields = await cardFields({
            avatar,
            chatMetadata: { scenario: 'Per-chat scenario override', mes_example: 'Per-chat example override' },
        });
        assert.equal(fields.scenario, 'Per-chat scenario override');
        assert.equal(fields.mesExamples, 'Per-chat example override');

        const fieldsNoOverride = await cardFields({ avatar, chatMetadata: {} });
        assert.equal(fieldsNoOverride.scenario, 'Carol\'s own scenario');
        assert.equal(fieldsNoOverride.mesExamples, '<START>\nCarol\'s own example');
    }

    {
        const fields = await cardFields({ personaDescription: 'Just a persona' });
        assert.equal(fields.system, '');
        assert.equal(fields.jailbreak, '');
        assert.equal(fields.description, '');
        assert.equal(fields.personality, '');
        assert.equal(fields.scenario, '');
        assert.equal(fields.mesExamples, '');
        assert.equal(fields.persona, 'Just a persona');
        assert.equal(fields.charDepthPromptDepth, 4);
        assert.equal(fields.charDepthPromptRole, 0);
    }

    {
        const avatarUser = await writeCharacter('Dave.png', {
            data: {
                name: 'Dave',
                extensions: { depth_prompt: { prompt: 'Dave depth note', depth: 7, role: 'user' } },
            },
        });
        const fieldsUser = await cardFields({ avatar: avatarUser });
        assert.equal(fieldsUser.charDepthPrompt, 'Dave depth note');
        assert.equal(fieldsUser.charDepthPromptDepth, 7);
        assert.equal(fieldsUser.charDepthPromptRole, 1, 'role \'user\' resolves to extension_prompt_roles.USER (1)');

        const avatarAssistant = await writeCharacter('Eve.png', {
            data: {
                name: 'Eve',
                extensions: { depth_prompt: { prompt: 'Eve depth note', depth: 0, role: 'assistant' } },
            },
        });
        const fieldsAssistant = await cardFields({ avatar: avatarAssistant });
        assert.equal(fieldsAssistant.charDepthPromptDepth, 0);
        assert.equal(fieldsAssistant.charDepthPromptRole, 2, 'role \'assistant\' resolves to extension_prompt_roles.ASSISTANT (2)');

        const avatarNumericRole = await writeCharacter('Frank.png', {
            data: {
                name: 'Frank',
                extensions: { depth_prompt: { prompt: 'Frank depth note', depth: 2, role: 1 } },
            },
        });
        const fieldsNumericRole = await cardFields({ avatar: avatarNumericRole });
        assert.equal(fieldsNumericRole.charDepthPromptRole, 1, 'a valid numeric role passes through unchanged');

        const avatarBadRole = await writeCharacter('Grace.png', {
            data: {
                name: 'Grace',
                extensions: { depth_prompt: { prompt: 'Grace depth note', role: 'not-a-role' } },
            },
        });
        const fieldsBadRole = await cardFields({ avatar: avatarBadRole });
        assert.equal(fieldsBadRole.charDepthPromptRole, 0, 'unrecognized role name falls back to SYSTEM (0)');
    }

    {
        const memberA = await writeCharacter('GroupMemberA.png', {
            description: 'A description',
            personality: 'A personality',
            scenario: 'A scenario',
            mes_example: 'A example line',
            data: { name: 'MemberA' },
        });
        const memberB = await writeCharacter('GroupMemberB.png', {
            description: 'B description',
            personality: 'B personality',
            scenario: 'B scenario',
            mes_example: 'B example line',
            data: { name: 'MemberB' },
        });
        const memberDisabled = await writeCharacter('GroupMemberDisabled.png', {
            description: 'Disabled description',
            data: { name: 'MemberDisabled' },
        });

        const appended = { of: DEFINITIONS.unmuted, point: await chatWith([memberA, memberB, memberDisabled], [memberDisabled]), prefix: '[<FIELDNAME> of {{char}}]\n', suffix: '\n[/<FIELDNAME>]' };

        const fields = await cardFields({
            avatar: memberA,
            ...appended,
            chatMetadata: {},
        });

        assert.ok(!fields.description.includes('Disabled description'), 'disabled member is skipped in APPEND mode');
        assert.equal(
            fields.description,
            '[Description of MemberA]\nA description\n[/Description]\n[Description of MemberB]\nB description\n[/Description]',
        );
        assert.equal(
            fields.personality,
            '[Personality of MemberA]\nA personality\n[/Personality]\n[Personality of MemberB]\nB personality\n[/Personality]',
        );
        assert.equal(
            fields.scenario,
            '[Scenario of MemberA]\nA scenario\n[/Scenario]\n[Scenario of MemberB]\nB scenario\n[/Scenario]',
        );
        assert.equal(
            fields.mesExamples,
            '[Example Messages of MemberA]\n<START>\nA example line\n[/Example Messages]\n'
            + '[Example Messages of MemberB]\n<START>\nB example line\n[/Example Messages]',
        );

        const fieldsAsDisabled = await cardFields({
            avatar: memberDisabled,
            ...appended,
        });
        assert.ok(fieldsAsDisabled.description.includes('Disabled description'), 'disabled member is included when it is the current avatar');

        const fieldsAppendDisabled = await cardFields({
            avatar: memberA,
            of: DEFINITIONS.everyone, point: await chatWith([memberA, memberDisabled], [memberDisabled]),
        });
        assert.ok(fieldsAppendDisabled.description.includes('Disabled description'), 'APPEND_DISABLED mode always includes disabled members');

        const fieldsOverride = await cardFields({
            avatar: memberA,
            ...appended,
            chatMetadata: { scenario: 'Group chat scenario override', mes_example: 'Group chat example override' },
        });
        assert.equal(fieldsOverride.scenario, 'Group chat scenario override');
        assert.equal(fieldsOverride.mesExamples, 'Group chat example override');

        const fieldsSwap = await cardFields({ avatar: memberA, point: await chatWith([memberA, memberB]) });
        assert.equal(fieldsSwap.description, 'A description');
    }

    {
        const memberNoPrompt = await writeCharacter('DepthMemberNone.png', {
            data: { name: 'DepthMemberNone' },
        });
        const memberWithPrompt = await writeCharacter('DepthMemberWith.png', {
            data: {
                name: 'DepthMemberWith',
                extensions: { depth_prompt: { prompt: 'Depth note for {{char}}', depth: 3, role: 'user' } },
            },
        });
        const memberDisabledCurrent = await writeCharacter('DepthMemberDisabledCurrent.png', {
            data: {
                name: 'DepthMemberDisabledCurrent',
                extensions: { depth_prompt: { prompt: 'Disabled-but-current note' } },
            },
        });
        const memberDisabledOther = await writeCharacter('DepthMemberDisabledOther.png', {
            data: {
                name: 'DepthMemberDisabledOther',
                extensions: { depth_prompt: { prompt: 'Disabled-and-not-current note' } },
            },
        });

        const point = await chatWith([memberNoPrompt, memberWithPrompt, memberDisabledCurrent, memberDisabledOther], [memberDisabledCurrent, memberDisabledOther]);

        const depthPrompts = (await definitions({ of: DEFINITIONS.unmuted, point, avatar: memberDisabledCurrent })).depthPrompts;
        assert.equal(depthPrompts.length, 2, 'no-prompt member excluded, disabled-and-not-current member excluded');
        const byText = depthPrompts.map(p => p.text);
        assert.ok(byText.includes('Depth note for DepthMemberWith'), 'enabled member with a depth_prompt is included, macro-substituted');
        assert.ok(byText.includes('Disabled-but-current note'), 'disabled member IS included when it is the current characterAvatar');
        assert.ok(!byText.includes('Disabled-and-not-current note'), 'disabled member that is NOT the current characterAvatar is excluded');

        const withPromptEntry = depthPrompts.find(p => p.text === 'Depth note for DepthMemberWith');
        assert.equal(withPromptEntry.depth, 3);
        assert.equal(withPromptEntry.role, 1, 'role \'user\' resolves to extension_prompt_roles.USER (1)');

        const disabledCurrentEntry = depthPrompts.find(p => p.text === 'Disabled-but-current note');
        assert.equal(disabledCurrentEntry.depth, 4, 'no explicit depth -> DEPTH_PROMPT_DEPTH_DEFAULT (4)');
        assert.equal(disabledCurrentEntry.role, 0, 'no explicit role -> SYSTEM (0)');

        const swapPrompts = (await definitions({ point: await chatWith([memberWithPrompt, memberNoPrompt]), avatar: memberWithPrompt })).depthPrompts;
        assert.deepEqual(swapPrompts, [], 'only the speaker\'s definitions: no depth prompts of those present');

        assert.deepEqual((await definitions({ avatar: memberWithPrompt })).depthPrompts, [], 'one person present: their note is among the fields');
        await assert.rejects(presentAt(lib, null, { speaker: 999999n }), /Character not found/);
        assert.deepEqual(await definitions({ of: DEFINITIONS.unmuted, prefix: '<', suffix: '>', avatar: memberWithPrompt }), await definitions({ avatar: memberWithPrompt }), 'one person present: nothing is joined');
    }

    console.log('character-card-fields.test.js: all assertions passed');
}

test('character-card-fields', async () => {
    try {
        await run();
    } finally {
        await user.close();
    }
});
