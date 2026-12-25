import assert from 'node:assert/strict';
import { test } from 'bun:test';

import { storyParts, storyWarnings } from './story-string.js';
import { isDefaultLayout, layoutOfContext, layoutOfMessages, messagesOfLayout, storyOfLayout } from './upstream-layout.js';
import { PROMPT_LAYOUT } from '../../public/scripts/settings.js';
import { layoutProblem, missingPlaces } from '@st/settings/prompt-layout';

const LAYOUT = PROMPT_LAYOUT.schema.default;
/** The sections before the chat that are switched on. */
const story = (/** @type {string} */ storyString, more = {}) => {
    const { layout, lost } = layoutOfContext({ story_string: storyString, story_string_position: 0, ...more });
    assert.equal(layoutProblem(layout), null);
    return { sections: (layout ?? []).filter(section => section.enabled !== false && !['chat_history', 'post_history_instructions'].includes(section.id)), warnings: storyWarnings('t', lost), layout };
};

test('a field becomes its place, with the text on its line around it', () => {
    const { sections, warnings } = story('Hi {{user}}.\n{{#if personality}}{{char}}\'s personality: {{personality}}\n{{/if}}{{scenario}}{{trim}}');
    assert.deepEqual(warnings, []);
    assert.deepEqual(sections, [
        { id: 'story_text_1', name: 'Text 1', text: 'Hi {{user}}.' },
        { id: 'char_personality', format: '{{char}}\'s personality: {{content}}' },
        { id: 'scenario' },
        { id: 'chat_examples' },
    ]);
});

test('an else branch is sent when the place is empty', () => {
    const { sections } = story('{{#if scenario}}S: {{scenario}}.\n{{else}}No scenario for {{char}}.\n{{/if}}End.');
    assert.deepEqual(sections.slice(0, 3), [
        { id: 'scenario', format: 'S: {{content}}.' },
        { id: 'story_text_1', name: 'Text 1', text: 'No scenario for {{char}}.', when: { empty: 'scenario' } },
        { id: 'story_text_2', name: 'Text 2', text: 'End.' },
    ]);
});

test('says what is lost, and what is only kept otherwise', () => {
    const { warnings } = story(
        '{{#unless scenario}}None.{{/unless}}{{group}}{{#if persona}}{{#if system}}{{system}}{{/if}}{{persona}}{{/if}}{{description}} and {{description}}\n{{wiBefore}}{{wiAfter}}',
    );
    assert.deepEqual(warnings, [
        't: cannot convert {{#unless scenario}}None.{{/unless}} to the prompt layout; dropped',
        't: dropped {{group}}: renders nothing',
        't: cannot convert {{#if persona}}{{#if system}}{{system}}{{/if}}{{persona}}{{/if}} to the prompt layout; dropped',
        't: cannot convert {{description}} to the prompt layout; dropped',
        't: " and ": only sent with {{description}}, whose line it is on',
        't: {{wiBefore}} and {{wiAfter}}: on lines of their own',
    ]);
    assert.match(storyWarnings('t', storyParts({ story_string: '{{#if description}}{{description}}' })?.lost ?? [])[0], /^t: cannot convert the whole story string/);
});

test('a story string among the messages is a group there', () => {
    const { layout } = story('{{description}}\n{{mesExamples}}', { story_string_position: 1, story_string_depth: 3, story_string_role: 1 });
    assert.deepEqual(layout?.find(section => section.id === 'story_string'), { id: 'story_string', name: 'Story string', parent: 'chat_history', at: { fromEnd: 3 }, role: 'user' });
    assert.equal(layout?.find(section => section.id === 'char_description')?.parent, 'story_string');
    assert.equal(layout?.find(section => section.id === 'chat_examples')?.parent, undefined);
});

test('a story string nobody chose is no layout of its own', () => {
    const upstream = '{{#if system}}{{system}}\n{{/if}}{{#if description}}{{description}}\n{{/if}}{{#if personality}}{{char}}\'s personality: {{personality}}\n{{/if}}{{#if scenario}}Scenario: {{scenario}}\n{{/if}}{{#if persona}}{{persona}}\n{{/if}}';
    assert.equal(layoutOfContext({ story_string: upstream }).layout, null);
    assert.notEqual(layoutOfContext({ story_string: `${upstream}Hi` }).layout, null);
});

const own = { identifier: 'own', name: 'Own', role: 'user', content: 'Own text.', injection_position: 1, injection_depth: 2, injection_order: 50, injection_trigger: ['swipe'], forbid_overrides: false };

test('upstream\'s prompt list becomes the layout and is written back', () => {
    const file = messagesOfLayout(LAYOUT).file;
    assert.ok(isDefaultLayout(layoutOfMessages(file)));
    assert.ok(isDefaultLayout(layoutOfMessages({})));
    assert.deepEqual(messagesOfLayout(LAYOUT).lost, []);

    const order = structuredClone(/** @type {any} */ (file.prompt_order[0]).order).reverse();
    order.find((/** @type {any} */ entry) => entry.identifier === 'nsfw').enabled = false;
    const changed = {
        prompts: [...file.prompts, own, { identifier: 'unlisted', name: 'Unlisted', content: 'Kept.' }],
        prompt_order: [{ character_id: 100000, order: [] }, { character_id: 100001, order: [...order, { identifier: 'own', enabled: true }] }],
        wi_format: '[{0}]',
    };
    const layout = layoutOfMessages(changed);
    assert.equal(layoutProblem(layout), null);
    assert.deepEqual(missingPlaces(layout), []);
    assert.deepEqual(layout.find(section => section.id === 'own'), { id: 'own', name: 'Own', text: 'Own text.', role: 'user', parent: 'chat_history', at: { fromEnd: 2 }, order: 50, when: { types: ['swipe'] } });
    assert.deepEqual(layout.find(section => section.id === 'unlisted'), { id: 'unlisted', name: 'Unlisted', text: 'Kept.', enabled: false });
    assert.equal(layout.find(section => section.id === 'world_info_before')?.format, '[{{content}}]');
    const back = messagesOfLayout(layout);
    assert.deepEqual(back.lost, []);
    assert.equal(back.file.wi_format, '[{0}]');
    assert.deepEqual(back.file.prompts.find(prompt => prompt.identifier === 'own'), { ...own, system_prompt: false, marker: false });
    assert.deepEqual(layoutOfMessages(back.file), layout);
});

test('what upstream sends although its order doesn\'t list it is sent last, and what the layout lacks isn\'t sent by upstream', () => {
    const listed = ['main', 'charDescription', 'chatHistory', 'scenario'].map(identifier => ({ identifier, enabled: identifier !== 'scenario' }));
    const layout = layoutOfMessages({ prompts: [{ identifier: 'charPersonality', role: 'user', injection_position: 1 }], prompt_order: [{ character_id: 100001, order: listed }] });
    const on = layout.filter(section => section.enabled !== false);
    assert.deepEqual(on.map(section => section.id), ['extension_prompts_before', 'system_prompt', 'extension_prompts_after', 'char_description', 'chat_history', 'world_info_before', 'world_info_after', 'char_personality', 'persona_description']);
    assert.deepEqual(on.find(section => section.id === 'char_personality'), { id: 'char_personality' });

    const { file } = messagesOfLayout([{ id: 'chat_history' }]);
    assert.deepEqual(layoutOfMessages(file).filter(section => section.enabled !== false && !section.id.startsWith('extension_prompts')).map(section => section.id), ['chat_history']);
});

test('a layout without notes\' places in upstream\'s order says so when it is written', () => {
    const layout = [...LAYOUT.slice(1), { id: 'extension_prompts_before', enabled: false }];
    assert.deepEqual(messagesOfLayout(layout).lost, ['where notes go: beside the system prompt', 'Notes before the system prompt: can’t be switched off']);
});

test('what is part of a group is written into the story string', () => {
    const { file } = storyOfLayout([{ id: 'group', name: 'Group', format: '<{{content}}>' }, { id: 'scenario', parent: 'group' }, { id: 'text', name: 'Text', text: 'Text.', parent: 'group' }, { id: 'chat_history' }]);
    assert.equal(file.story_string, '<{{#if scenario}}{{scenario}}\n{{/if}}Text.\n>\n{{trim}}');
});

test('a layout is written as a story string and read back', () => {
    const { layout } = story('{{#if system}}{{system}}\n{{/if}}Text.\n{{#if scenario}}S: {{scenario}}\n{{else}}None.\n{{/if}}');
    const { file, lost } = storyOfLayout(layout ?? []);
    assert.deepEqual(lost, []);
    assert.equal(file.story_string, '{{#if system}}{{system}}\n{{/if}}Text.\n{{#if scenario}}S: {{scenario}}\n{{/if}}{{#if scenario}}{{else}}None.\n{{/if}}{{trim}}');
});
