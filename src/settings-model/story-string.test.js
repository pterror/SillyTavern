import assert from 'node:assert/strict';
import { test } from 'node:test';

import { contextWithStoryPrompts, storyStringToPrompts, unconvertedWarnings } from './story-string.js';

test('each if-block becomes its field\'s marker, wrapped in the text around the field', () => {
    const { prompts, unconverted } = storyStringToPrompts('Hi {{user}}.\n{{#if personality}}{{char}}\'s personality: {{personality}}\n{{/if}}{{scenario}}{{trim}}');
    assert.deepEqual(unconverted, []);
    assert.deepEqual(prompts, [
        { identifier: 'storyText1', name: 'Text 1', content: 'Hi {{user}}.\n' },
        { identifier: 'charPersonality', name: 'Char Personality', marker: true, prefix: '{{char}}\'s personality: ', suffix: '\n', when: { not: { empty: 'charPersonality' } } },
        { identifier: 'scenario', name: 'Scenario', marker: true, prefix: '', suffix: '' },
    ]);
});

test('an else branch becomes an entry sent while its field is empty', () => {
    const { prompts, unconverted } = storyStringToPrompts('{{#if scenario}}S: {{scenario}}.{{else}}No scenario for {{char}}.{{/if}} End.');
    assert.deepEqual(unconverted, []);
    assert.deepEqual(prompts, [
        { identifier: 'scenario', name: 'Scenario', marker: true, prefix: 'S: ', suffix: '.', when: { not: { empty: 'scenario' } } },
        { identifier: 'storyText1', name: 'Text 1', content: 'No scenario for {{char}}.', when: { empty: 'scenario' } },
        { identifier: 'storyText2', name: 'Text 2', content: ' End.' },
    ]);
});

test('names exactly what it can\'t convert, and leaves it out', () => {
    const { prompts, unconverted } = storyStringToPrompts(
        '{{#unless scenario}}None.{{/unless}}{{#if description}}{{description}}{{else if persona}}{{persona}}{{/if}}{{group}}'
        + '{{#if persona}}{{#if system}}{{system}}{{/if}}{{persona}}{{/if}}{{#if system}}{{else}}{{system}}{{/if}}{{description}}'
        + '{{#if wiBefore}}{{random}}{{wiBefore}}{{/if}}{{#if wiAfter}}{{wiAfter}}{{else}}{{scenario}}{{/if}}',
    );
    assert.deepEqual(unconvertedWarnings('t', unconverted), [
        't: the story string\'s {{#unless scenario}}None.{{/unless}} couldn\'t be converted into the prompt list; left out',
        't: the story string\'s {{#if description}}{{description}}{{else if persona}}{{persona}}{{/if}} couldn\'t be converted into the prompt list; left out',
        't: {{group}} rendered nothing in a story string; left out',
        't: the story string\'s {{#if persona}}{{#if system}}{{system}}{{/if}}{{persona}}{{/if}} couldn\'t be converted into the prompt list; left out',
        't: the story string\'s {{#if system}}{{else}}{{system}}{{/if}} couldn\'t be converted into the prompt list; left out',
        't: {{random}} rendered nothing in a story string; left out',
        't: the story string\'s {{#if wiAfter}}{{wiAfter}}{{else}}{{scenario}}{{/if}} couldn\'t be converted into the prompt list; left out',
    ]);
    assert.deepEqual(prompts.map(prompt => prompt.identifier), ['charDescription', 'worldInfoBefore']);
});

test('a field a story string has twice is converted once', () => {
    const { prompts, unconverted } = storyStringToPrompts('{{description}} and {{description}}');
    assert.deepEqual(unconverted, [{ part: '{{description}}', renderedNothing: false }]);
    assert.deepEqual(prompts.map(prompt => prompt.identifier), ['charDescription', 'storyText1']);
});

test('a story string that doesn\'t parse is left out whole', () => {
    const { prompts, unconverted } = storyStringToPrompts('{{#if description}}{{description}}');
    assert.deepEqual(prompts, []);
    assert.equal(unconverted.length, 1);
    assert.match(unconverted[0].part, /^the whole story string/);
    assert.equal(unconverted[0].renderedNothing, false);
});

test('a context template gets its list in place of its story string, with the anchors a template before them lacked', () => {
    const { context } = contextWithStoryPrompts({ name: 'Old', story_string: '{{description}}', chat_start: '***' });
    assert.equal(Object.hasOwn(context, 'story_string'), false);
    assert.deepEqual(context.prompts.map((/** @type {any} */ prompt) => prompt.identifier), ['anchorBefore', 'charDescription', 'anchorAfter']);
    assert.deepEqual(context.prompt_order, [{ character_id: 100001, order: context.prompts.map((/** @type {any} */ prompt) => ({ identifier: prompt.identifier, enabled: true })) }]);
    assert.equal(context.chat_start, '***');
    const converted = { name: 'New', prompts: [], prompt_order: [] };
    assert.equal(contextWithStoryPrompts(converted).context, converted);
});
