import assert from 'node:assert/strict';
import { test } from 'bun:test';

import { contextWithStoryPrompts, storyStringToPrompts, unconvertedWarnings, withoutUnchosenStory } from './story-string.js';

test('if-block becomes a field marker with surrounding text as prefix and suffix', () => {
    const { prompts, unconverted } = storyStringToPrompts('Hi {{user}}.\n{{#if personality}}{{char}}\'s personality: {{personality}}\n{{/if}}{{scenario}}{{trim}}');
    assert.deepEqual(unconverted, []);
    assert.deepEqual(prompts, [
        { identifier: 'storyText1', name: 'Text 1', content: 'Hi {{user}}.\n' },
        { identifier: 'char_personality', name: 'Char Personality', marker: true, prefix: '{{char}}\'s personality: ', suffix: '\n', when: { not: { empty: 'char_personality' } } },
        { identifier: 'scenario', name: 'Scenario', marker: true, prefix: '', suffix: '' },
    ]);
});

test('else branch becomes an entry sent when the field is empty', () => {
    const { prompts, unconverted } = storyStringToPrompts('{{#if scenario}}S: {{scenario}}.{{else}}No scenario for {{char}}.{{/if}} End.');
    assert.deepEqual(unconverted, []);
    assert.deepEqual(prompts, [
        { identifier: 'scenario', name: 'Scenario', marker: true, prefix: 'S: ', suffix: '.', when: { not: { empty: 'scenario' } } },
        { identifier: 'storyText1', name: 'Text 1', content: 'No scenario for {{char}}.', when: { empty: 'scenario' } },
        { identifier: 'storyText2', name: 'Text 2', content: ' End.' },
    ]);
});

test('lists unconvertible parts and drops them', () => {
    const { prompts, unconverted } = storyStringToPrompts(
        '{{#unless scenario}}None.{{/unless}}{{#if description}}{{description}}{{else if persona}}{{persona}}{{/if}}{{group}}'
        + '{{#if persona}}{{#if system}}{{system}}{{/if}}{{persona}}{{/if}}{{#if system}}{{else}}{{system}}{{/if}}{{description}}'
        + '{{#if wiBefore}}{{random}}{{wiBefore}}{{/if}}{{#if wiAfter}}{{wiAfter}}{{else}}{{scenario}}{{/if}}',
    );
    assert.deepEqual(unconvertedWarnings('t', unconverted), [
        't: cannot convert {{#unless scenario}}None.{{/unless}} to prompt list; dropped',
        't: cannot convert {{#if description}}{{description}}{{else if persona}}{{persona}}{{/if}} to prompt list; dropped',
        't: dropped {{group}}: renders nothing',
        't: cannot convert {{#if persona}}{{#if system}}{{system}}{{/if}}{{persona}}{{/if}} to prompt list; dropped',
        't: cannot convert {{#if system}}{{else}}{{system}}{{/if}} to prompt list; dropped',
        't: dropped {{random}}: renders nothing',
        't: cannot convert {{#if wiAfter}}{{wiAfter}}{{else}}{{scenario}}{{/if}} to prompt list; dropped',
    ]);
    assert.deepEqual(prompts.map(prompt => prompt.identifier), ['char_description', 'world_info_before']);
});

test('converts a repeated field once', () => {
    const { prompts, unconverted } = storyStringToPrompts('{{description}} and {{description}}');
    assert.deepEqual(unconverted, [{ part: '{{description}}', renderedNothing: false }]);
    assert.deepEqual(prompts.map(prompt => prompt.identifier), ['char_description', 'storyText1']);
});

test('drops an unparsable story string', () => {
    const { prompts, unconverted } = storyStringToPrompts('{{#if description}}{{description}}');
    assert.deepEqual(prompts, []);
    assert.equal(unconverted.length, 1);
    assert.match(unconverted[0].part, /^the whole story string/);
    assert.equal(unconverted[0].renderedNothing, false);
});

test('replaces story_string with prompts and adds missing anchors', () => {
    const { context } = contextWithStoryPrompts({ name: 'Old', story_string: '{{description}}', chat_start: '***' });
    assert.equal(Object.hasOwn(context, 'story_string'), false);
    assert.deepEqual(context.prompts.map((/** @type {any} */ prompt) => prompt.identifier), ['extension_prompts_before', 'char_description', 'extension_prompts_after']);
    assert.deepEqual(context.prompt_order, context.prompts.map((/** @type {any} */ prompt) => ({ identifier: prompt.identifier, enabled: true })));
    assert.equal(context.chat_start, '***');
    const converted = { name: 'New', prompts: [], prompt_order: [] };
    assert.equal(contextWithStoryPrompts(converted).context, converted);
});

test('a story string nobody chose is left to our default, which has a place for lorebook entries', () => {
    const upstream = '{{#if system}}{{system}}\n{{/if}}{{#if description}}{{description}}\n{{/if}}{{#if personality}}{{char}}\'s personality: {{personality}}\n{{/if}}{{#if scenario}}Scenario: {{scenario}}\n{{/if}}{{#if persona}}{{persona}}\n{{/if}}';
    assert.deepEqual(withoutUnchosenStory({ story_string: upstream, chat_start: '***' }), { chat_start: '***' });
    const chosen = { story_string: `${upstream}Hi` };
    assert.equal(withoutUnchosenStory(chosen), chosen);
});
