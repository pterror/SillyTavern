import assert from 'node:assert/strict';
import { test } from 'node:test';

import { baseChatReplace, substituteNames } from './name-substitution.js';
import { withOriginal } from '../public/scripts/name-macros.js';
import { extractMessageBias, withoutBiasMarkers } from './prompt-line-formatting.js';

const solo = { name1: 'Ann', name2: 'Bo' };
const group = { name1: 'Ann', name2: 'Bo', isGroup: true, groupMembers: ['Bo', 'Cy'] };

test('fills the three names in any case and with spaces inside the braces', () => {
    assert.equal(substituteNames('{{user}}, {{ CHAR }} and {{Group}}', solo), 'Ann, Bo and Bo');
    assert.equal(substituteNames('{{group}}', group), 'Bo, Cy');
    assert.equal(substituteNames('{{group}}', { ...group, group: 'Given' }), 'Given');
    assert.equal(substituteNames('{{{{char}}}}', solo), '{{Bo}}');
});

test('leaves every other macro and marker as written', () => {
    const text = '{{charIfNotGroup}} {{persona}} {{random::a::b}} {{char::x}} {{!char}} <USER> <BOT> {{original}} {{outlet::x}}';
    assert.equal(substituteNames(text, solo), text);
});

test('removes carriage returns from card text', () => {
    assert.equal(baseChatReplace('a\r\n{{user}}', solo), 'a\nAnn');
});

test('places the global prompt at the first {{original}} only', () => {
    assert.equal(withOriginal('A {{original}} B {{ Original }}', 'G {{char}}'), 'A G {{char}} B ');
});

test('reads the bias a message sets and leaves its markers out of what is sent', () => {
    assert.equal(extractMessageBias('Go {{bias "angry"}} {{bias \'calm\'}} {{bias 12}}'), ' angry calm 12');
    assert.equal(extractMessageBias('{{bias "a \\"q\\" b"}} {{Bias "x"}}'), ' a "q" b');
    assert.equal(extractMessageBias('plain {{char}}'), '');
    assert.equal(withoutBiasMarkers('Go {{bias "angry"}}. {{bias::x}} {{char}}'), 'Go .  {{char}}');
});
