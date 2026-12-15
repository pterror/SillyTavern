import assert from 'node:assert/strict';
import fs from 'node:fs';
import { getBiasStrings, formatMessageHistoryItem, lastPromptLineParts, plainHistoryLine, IGNORE_SYMBOL } from './prompt-line-formatting.js';

const modifyLastPromptLine = (last, params) => lastPromptLineParts(params)
    .reduce((text, part) => text + (part.breakBefore && !text.endsWith('\n') ? '\n' : '') + part.text, last);

const instructPreset = {
    wrap: true,
    macro: true,
    names_behavior: 'force',
    input_sequence: '### Instruction:',
    output_sequence: '### Response:',
    first_output_sequence: '',
    last_output_sequence: '### Response (last):',
    first_input_sequence: '',
    last_input_sequence: '### Instruction (last):',
    input_suffix: '',
    output_suffix: '',
    system_sequence: '### System:',
    system_suffix: '',
    system_same_as_user: false,
    last_system_sequence: '',
};

assert.deepEqual(
    getBiasStrings({ textareaText: 'whatever {{bias "x"}}', type: 'impersonate', chat: [] }),
    { messageBias: '', promptBias: '', isUserPromptBias: false },
    'impersonate short-circuits',
);
assert.deepEqual(
    getBiasStrings({ textareaText: 'whatever', type: 'continue', chat: [] }),
    { messageBias: '', promptBias: '', isUserPromptBias: false },
    'continue short-circuits',
);

{
    const chat = [
        { is_user: true, mes: 'calm', extra: {} },
        { is_user: true, mes: 'Go. {{bias "[angry]"}}', extra: { bias: ' [ignored]' } },
        { is_user: false },
    ];
    const result = getBiasStrings({ textareaText: '', type: 'send', chat });
    assert.equal(result.messageBias, '', 'no textarea -> no messageBias');
    assert.equal(result.promptBias, ' [angry]', 'reads the bias the most recent eligible message writes, not extra.bias');
    assert.equal(result.isUserPromptBias, false);
}

{
    const chat = [
        { is_user: true, mes: '{{bias "[old]"}}' },
        { is_user: true, mes: '{{bias "[newest, should be skipped for swipe]"}}' },
    ];
    const result = getBiasStrings({ textareaText: '', type: 'swipe', chat });
    assert.equal(result.promptBias, ' [old]', 'swipe skips the last chat entry');
}

{
    const chat = [{ is_user: true, extra: {} }];
    const result = getBiasStrings({ textareaText: '', type: 'send', chat, userPromptBias: ' [default bias]' });
    assert.equal(result.promptBias, ' [default bias]');
    assert.equal(result.isUserPromptBias, true, 'isUserPromptBias true when promptBias came from userPromptBias');
}

{
    const result = getBiasStrings({ textareaText: '{{bias "explicit"}}', type: 'send', chat: [], userPromptBias: ' [default bias]' });
    assert.equal(result.isUserPromptBias, false);
    assert.equal(result.messageBias, ' explicit');
}

{
    const macroContext = { name1: 'Alice', name2: 'Bob' };
    const result = getBiasStrings({
        textareaText: '{{bias "{{user}} loves {{char}}"}}',
        type: 'send',
        chat: [],
        macroContext,
    });
    assert.equal(result.messageBias, ' Alice loves Bob', 'messageBias gets substituteParams applied');
    assert.equal(result.promptBias, ' Alice loves Bob', 'promptBias gets substituteParams applied');
}

const plain = JSON.parse(fs.readFileSync(new URL('../default/content/presets/instruct/Plain.json', import.meta.url), 'utf8'));

assert.equal(plainHistoryLine({ name: 'Alice', mes: 'hello there', is_user: true }, 'Bob'), 'Alice: hello there\n');
assert.equal(plainHistoryLine({ name: '', mes: 'hello there', is_user: true }, 'Bob'), 'hello there\n');
assert.equal(plainHistoryLine({ name: 'Narrator', mes: 'The sun sets.', is_user: false, extra: { type: 'narrator' } }, 'Bob'), 'The sun sets.\n');
assert.equal(plainHistoryLine({ name: 'Alice', mes: 'hello', is_user: true, extra: { [IGNORE_SYMBOL]: true } }, 'Bob'), '');

assert.equal(
    formatMessageHistoryItem({ name: 'Alice', mes: 'hello there', is_user: true }, undefined, { name1: 'Alice', name2: 'Bob', instructPreset: plain }),
    'Alice: hello there\n',
    'the Plain template writes a message as its name and text',
);
assert.equal(
    formatMessageHistoryItem({ name: 'Narrator', mes: 'The sun sets.', is_user: false, extra: { type: 'narrator' } }, undefined, { name1: 'Alice', name2: 'Bob', instructPreset: plain }),
    'The sun sets.\n',
);
assert.equal(
    formatMessageHistoryItem({ name: 'Alice', mes: 'hello', is_user: true, extra: { [IGNORE_SYMBOL]: true } }, undefined, { name1: 'Alice', name2: 'Bob', instructPreset }),
    '',
);

{
    const result = formatMessageHistoryItem({ name: 'Bob', mes: 'hi', is_user: false }, undefined, { isGroup: false, name1: 'Alice', name2: 'Bob', instructPreset });
    assert.ok(result.includes('### Response:'), `expected instruct wrapper in: ${result}`);
    assert.ok(result.includes('hi'));
}

function baseParams(overrides = {}) {
    return {
        quiet_prompt: '',
        name1: 'Alice',
        name2: 'Bob',
        quietToLoud: false,
        type: 'send',
        quietName: undefined,
        isImpersonate: false,
        promptBias: '',
        isContinue: false,
        isGroup: false,
        instructPreset,
        ...overrides,
    };
}

{
    const result = modifyLastPromptLine('base', baseParams({ quiet_prompt: 'Summarize this', quietToLoud: false, isContinue: false }));
    assert.ok(result.includes('### System:'), result);
    assert.ok(result.includes('Summarize this'));
}

{
    const quietResult = modifyLastPromptLine('base', baseParams({ type: 'quiet', quiet_prompt: 'Do X', quietToLoud: true }));
    const nonQuietResult = modifyLastPromptLine('base', baseParams({ type: 'send' }));
    assert.notEqual(quietResult, nonQuietResult);
    assert.ok(nonQuietResult.includes('### Response (last):'), nonQuietResult);
}

{
    const impersonateResult = modifyLastPromptLine('base', baseParams({ isImpersonate: true }));
    const normalResult = modifyLastPromptLine('base', baseParams({ isImpersonate: false }));
    assert.ok(impersonateResult.includes('### Instruction (last):'), impersonateResult);
    assert.ok(normalResult.includes('### Response (last):'), normalResult);
}

assert.equal(modifyLastPromptLine('base\n', baseParams({ instructPreset: plain })), 'base\nBob:', 'the Plain template starts the reply with its name');
assert.equal(modifyLastPromptLine('base\n', baseParams({ instructPreset: plain, isImpersonate: true })), 'base\nAlice:');
assert.equal(modifyLastPromptLine('base', baseParams({ instructPreset: plain, isContinue: true })), 'base', 'a continued message has its name in the history already');
assert.equal(modifyLastPromptLine('base\n', baseParams({ instructPreset: plain, promptBias: 'Sure,' })), 'base\nBob: Sure,', 'Start Reply With follows the name as a message\'s text does');

console.log('All prompt-line-formatting tests passed.');
