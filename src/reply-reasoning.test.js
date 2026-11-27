import assert from 'node:assert/strict';
import { describe, test } from 'node:test';


const { cleanUpReply, trimToEndSentence } = await import('./reply-cleanup.js');
const { finishReply, finishUnstoredReply, splitImportedReasoning, noteReplyReasoning, noteReplyText, extractReasoningFromData, extractReasoningSignatureFromData } = await import('./reply-reasoning.js');
const { reasoningOf, splitReasoningBlock } = await import('../public/scripts/reasoning-block.js');

/** @returns {import('./reply-reasoning.js').ReplyFinishSettings} */
function settings(overrides = {}) {
    return {
        mainApi: 'textgenerationwebui', source: 'llamacpp', showThoughts: true, hiddenReasoningModel: false,
        autoParse: true, prefix: '<think>', suffix: '</think>', promptPrefix: '<think>', trimSpaces: true, replyBias: '',
        macroContext: { name1: 'User', name2: 'Bot' },
        api: 'llamacpp', model: null,
        name1: 'User', name2: 'Bot',
        stoppingStringsParams: {
            namesAsStopStrings: true, name1: 'User', name2: 'Bot', isGroup: false, groupMemberNames: [], singleLine: false,
            instructPreset: {}, contextSettings: {}, customStoppingStringsRaw: '', customStoppingStringsMacro: true, macroContext: { name1: 'User', name2: 'Bot' },
        },
        collapseNewlines: false, allowName1Display: false, allowName2Display: false, instruct: {}, isGroup: false, groupMemberNames: [],
        disableGroupTrimming: false, trimSentences: false,
        ...overrides,
    };
}

function pending(overrides = {}) {
    return { isContinue: false, isSwipe: false, anchorContent: null, generationStop: { startedAt: Date.now() - 1000 }, finish: settings(), ...overrides };
}

describe('splitReasoningBlock', () => {
    const s = { prefix: '<think>', suffix: '</think>', trimSpaces: true };

    test('splits a block at the start after whitespace', () => {
        assert.deepEqual(splitReasoningBlock('\n<think>\nplan\n</think>\n\nHello', s), { reasoning: 'plan', content: 'Hello' });
    });

    test('splits mixed-case tags complete or streamed', () => {
        for (const streamed of [false, true]) {
            assert.deepEqual(splitReasoningBlock('<THINK>Plan</ThInK>Answer', s, { streamed }), { reasoning: 'Plan', content: 'Answer' });
        }
        assert.deepEqual(splitReasoningBlock('<ThInK>Plan', s, { streamed: true }), { reasoning: 'Plan', content: '' });
        const p = pending();
        noteReplyText(p, '<THINK>Plan</Th');
        noteReplyText(p, '<THINK>Plan</ThInK>Answer');
        const finished = finishReply(p, '<THINK>Plan</ThInK>Answer');
        assert.equal(finished.mes, 'Answer');
        assert.equal(reasoningOf(finished.extra), 'Plan');
        assert.equal(typeof finished.extra.reasoning_duration, 'number');
    });

    test('does not split a block that is not at the start', () => {
        assert.equal(splitReasoningBlock('Hi <think>x</think> there', s), null);
    });

    test('splits the first block anywhere when not strict', () => {
        assert.deepEqual(splitReasoningBlock('Hi <think>x</think> there', s, { strict: false }), { reasoning: 'x', content: 'Hi  there' });
    });

    test('treats an unclosed block as reasoning only when streamed', () => {
        assert.equal(splitReasoningBlock('<think>still thinking', s), null);
        assert.deepEqual(splitReasoningBlock('<think>still thinking', s, { streamed: true }), { reasoning: 'still thinking', content: '' });
    });

    test('matches a custom prefix and suffix literally', () => {
        const custom = { prefix: '<|channel>thought', suffix: '<channel|>', trimSpaces: true };
        assert.deepEqual(splitReasoningBlock('<|channel>thought\nweighing it\n<channel|>Answer.', custom), { reasoning: 'weighing it', content: 'Answer.' });
        assert.deepEqual(splitReasoningBlock('<|channel>thought\nweighing it\n<channel|>Answer.', custom, { streamed: true }), { reasoning: 'weighing it', content: 'Answer.' });
    });

    test('keeps spaces with trim_spaces off', () => {
        assert.deepEqual(splitReasoningBlock('<think> a </think> b ', { ...s, trimSpaces: false }), { reasoning: ' a ', content: ' b ' });
    });
});

describe('finishReply', () => {
    const gemma = { prefix: '<|channel>thought\n', suffix: '<channel|>', promptPrefix: '<|channel>thought\n' };

    test('keeps an empty block, streamed or prefilled', () => {
        for (const stream of [false, true]) {
            for (const [replyBias, text] of [['', '<|channel>thought\n<channel|>Hello.'], ['<|channel>thought\n', '<channel|>Hello.']]) {
                const p = pending({ finish: settings({ ...gemma, replyBias }) });
                if (stream) noteReplyText(p, text);
                const finished = finishReply(p, text);
                assert.equal(finished.mes, 'Hello.');
                assert.equal(reasoningOf(finished.extra), '', `stream ${stream}, prefill ${JSON.stringify(replyBias)}`);
            }
        }
    });

    test('returns no block for a reply without one', () => {
        const finished = finishReply(pending({ finish: settings(gemma) }), 'Hello.');
        assert.equal(finished.mes, 'Hello.');
        assert.equal(reasoningOf(finished.extra), null);
    });

    test('sends an open empty block back as the reply prefix on continue', () => {
        const anchorContent = { mes: '', is_user: false, extra: { reasoning: '', reasoning_type: 'manual' } };
        const finished = finishReply(pending({ isContinue: true, anchorContent, finish: settings(gemma) }), 'Short.<channel|>Hello.');
        assert.equal(finished.mes, 'Hello.');
        assert.equal(reasoningOf(finished.extra), 'Short.');
    });

    test('moves the block into extra.reasoning with auto-parse', () => {
        const finished = finishReply(pending(), '<think>plan</think>\nHello there');
        assert.deepEqual(finished, {
            mes: 'Hello there',
            extra: { reasoning: 'plan', reasoning_duration: null, reasoning_signature: null, reasoning_type: 'parsed' },
        });
    });

    test('times a streamed block from the request to the text after it', () => {
        const p = pending({ generationStop: { startedAt: Date.now() - 5000 } });
        noteReplyText(p, '<think>pl');
        noteReplyText(p, '<think>plan</think>');
        assert.equal(p.replyStream.reasoningEndedAt, null, 'no text after the block yet');
        noteReplyText(p, '<think>plan</think>Hi');
        assert.ok(p.replyStream.reasoningEndedAt);
        const finished = finishReply(p, '<think>plan</think>Hi');
        assert.equal(finished.mes, 'Hi');
        assert.equal(finished.extra.reasoning, 'plan');
        assert.equal(finished.extra.reasoning_type, 'parsed');
        assert.ok(finished.extra.reasoning_duration >= 5000 && finished.extra.reasoning_duration < 60000, String(finished.extra.reasoning_duration));
    });

    test('leaves the text as generated with auto-parse off', () => {
        const finished = finishReply(pending({ finish: settings({ autoParse: false }) }), '<think>plan</think>Hello');
        assert.equal(finished.mes, '<think>plan</think>Hello');
        assert.equal(finished.extra.reasoning, '');
        assert.equal('reasoning_type' in finished.extra, false);
    });

    test('splits off a <think> opened by "Start Reply With"', () => {
        const finished = finishReply(pending({ finish: settings({ replyBias: '<think>\n' }) }), 'plan\n</think>\nHello');
        assert.equal(finished.mes, 'Hello');
        assert.equal(finished.extra.reasoning, 'plan');
    });

    test('keeps non-streamed native reasoning with no type', () => {
        const p = pending({ finish: settings({ mainApi: 'openai', source: 'deepseek' }) });
        const data = { choices: [{ message: { content: 'Hi', reasoning_content: ' thought ' } }] };
        const finished = finishReply(p, 'Hi', { data });
        assert.deepEqual(finished, { mes: 'Hi', extra: { reasoning: 'thought', reasoning_duration: null, reasoning_signature: null } });
    });

    test('drops chat completion reasoning with "show thoughts" off', () => {
        const p = pending({ finish: settings({ mainApi: 'openai', source: 'deepseek', showThoughts: false, autoParse: false }) });
        const data = { choices: [{ message: { content: 'Hi', reasoning_content: 'thought' } }] };
        assert.equal(finishReply(p, 'Hi', { data }).extra.reasoning, '');
        noteReplyReasoning(p, 'thought');
        assert.equal(p.replyStream, undefined);
    });

    test('types streamed native reasoning as model, timed to the first text', () => {
        const p = pending({ finish: settings({ mainApi: 'openai', source: 'custom' }), generationStop: { startedAt: Date.now() - 2000 } });
        noteReplyReasoning(p, 'step one, ');
        noteReplyReasoning(p, 'step two');
        noteReplyText(p, 'Done');
        const finished = finishReply(p, 'Done');
        assert.equal(finished.mes, 'Done');
        assert.equal(finished.extra.reasoning, 'step one, step two');
        assert.equal(finished.extra.reasoning_type, 'model');
        assert.ok(finished.extra.reasoning_duration >= 2000);
    });

    test('prefers native reasoning over a block in the text', () => {
        const p = pending();
        noteReplyReasoning(p, 'native');
        noteReplyText(p, '<think>x</think>y');
        const finished = finishReply(p, '<think>x</think>y');
        assert.equal(finished.extra.reasoning, 'native');
        assert.equal(finished.mes, '<think>x</think>y');
    });

    test('lengthens the message on continue, keeping its reasoning', () => {
        const anchorContent = { mes: 'Hello', extra: { reasoning: 'old', reasoning_type: 'parsed', reasoning_duration: 1200 } };
        const finished = finishReply(pending({ isContinue: true, anchorContent }), ' world');
        assert.deepEqual(finished, { mes: 'Hello world', extra: { reasoning: 'old', reasoning_duration: 1200, reasoning_signature: null, reasoning_type: 'parsed' } });
    });

    test('continues the reasoning of an all-reasoning message', () => {
        const anchorContent = { mes: '', extra: { reasoning: 'first,', reasoning_type: 'parsed' } };
        const finished = finishReply(pending({ isContinue: true, anchorContent }), ' second</think>Answer');
        assert.equal(finished.mes, 'Answer');
        assert.equal(finished.extra.reasoning, 'first, second');
    });

    test('stores the text as generated without settings', () => {
        const finished = finishReply({ isContinue: false }, ' <think>x</think>y ');
        assert.equal(finished.mes, ' <think>x</think>y ');
    });
});

describe('finishUnstoredReply', () => {
    test('splits the block off with auto-parse on', () => {
        const finished = finishUnstoredReply({ finish: { autoParse: true, prefix: '<think>', suffix: '</think>', trimSpaces: true } }, '<think>plan</think> Go north.');
        assert.deepEqual(finished, { mes: 'Go north.', extra: { reasoning: 'plan', reasoning_type: 'parsed' } });
    });

    test('leaves the text as generated with auto-parse off', () => {
        const finished = finishUnstoredReply({ finish: { autoParse: false, prefix: '<think>', suffix: '</think>', trimSpaces: true } }, '<think>plan</think> Go north.');
        assert.deepEqual(finished, { mes: '<think>plan</think> Go north.', extra: {} });
    });

    test('leaves an unclosed block in the text, streamed too', () => {
        const pending = { finish: { autoParse: true, prefix: '<think>', suffix: '</think>', trimSpaces: true } };
        noteReplyText(pending, '<think>still');
        assert.deepEqual(finishUnstoredReply(pending, '<think>still'), { mes: '<think>still', extra: {} });
    });
});

describe('splitImportedReasoning', () => {
    const format = { autoParse: true, prefix: '<think>', suffix: '</think>', trimSpaces: true };

    test('splits character messages, not user messages or those holding reasoning', () => {
        const messages = [
            { name: 'User', is_user: true, mes: '<think>mine</think>Hi.', extra: {} },
            { name: 'Bot', is_user: false, mes: '<think>plan</think>Hello.', extra: { api: 'x' } },
            { name: 'Bot', is_user: false, mes: '<think>kept</think>Inline.', extra: { reasoning: 'own', reasoning_type: 'parsed' } },
        ];
        const split = splitImportedReasoning(messages, format);
        assert.equal(split[0], messages[0]);
        assert.deepEqual(split[1], { name: 'Bot', is_user: false, mes: 'Hello.', extra: { api: 'x', reasoning: 'plan', reasoning_type: 'parsed' } });
        assert.equal(split[2], messages[2]);
    });

    test('splits each swipe into its own swipe_info extra', () => {
        const message = {
            name: 'Bot', is_user: false, mes: '<think>b</think>Second.', swipe_id: 1, extra: {},
            swipes: ['<think>a</think>First.', '<think>b</think>Second.', 'Third.'],
            swipe_info: [{ send_date: 1, extra: {} }, { send_date: 2, extra: {} }],
        };
        const [split] = splitImportedReasoning([message], format);
        assert.equal(split.mes, 'Second.');
        assert.deepEqual(split.swipes, ['First.', 'Second.', 'Third.']);
        assert.deepEqual(split.swipe_info, [
            { send_date: 1, extra: { reasoning: 'a', reasoning_type: 'parsed' } },
            { send_date: 2, extra: { reasoning: 'b', reasoning_type: 'parsed' } },
        ]);
        assert.deepEqual(split.extra, {}, 'the message\'s own extra, which every swipe without its own entry is read with, is left alone');
    });

    test('leaves the messages as they are with auto-parse off', () => {
        const messages = [{ name: 'Bot', is_user: false, mes: '<think>plan</think>Hello.', extra: {} }];
        assert.equal(splitImportedReasoning(messages, { ...format, autoParse: false }), messages);
    });
});

describe('native reasoning extraction', () => {
    test('extracts Claude thinking blocks', () => {
        const data = { content: [{ type: 'thinking', thinking: 'a' }, { type: 'text', text: 'b' }, { type: 'thinking', thinking: 'c' }] };
        assert.equal(extractReasoningFromData(data, settings({ mainApi: 'openai', source: 'claude' })), 'a\n\nc');
    });

    test('extracts Ollama thinking', () => {
        assert.equal(extractReasoningFromData({ thinking: 't' }, settings({ source: 'ollama' })), 't');
    });

    test('extracts the OpenRouter signature', () => {
        const data = { choices: [{ message: { reasoning_details: [{ id: 'tool_1', type: 'reasoning.encrypted', data: 'no' }, { id: 'r', type: 'reasoning.encrypted', data: 'sig' }] } }] };
        assert.equal(extractReasoningSignatureFromData(data, settings({ mainApi: 'openai', source: 'openrouter' })), 'sig');
    });
});

describe('cleanUpMessage()', () => {
    test('cuts off a partial stopping string at the end', () => {
        const s = settings({ stoppingStringsParams: { ...settings().stoppingStringsParams, customStoppingStringsRaw: JSON.stringify(['###END']) } });
        assert.equal(cleanUpReply('A fine answer.\n###E', s, { isContinue: false }), 'A fine answer.');
        assert.equal(cleanUpReply('Hello.\nUs', settings(), { isContinue: false }), 'Hello.');
    });

    test('trims incomplete sentences', () => {
        assert.equal(cleanUpReply('One sentence. And a half', settings({ trimSentences: true }), { isContinue: false }), 'One sentence.');
        assert.equal(trimToEndSentence('No end at all '), 'No end at all');
    });

    test('trims speaker names from the reply', () => {
        assert.equal(cleanUpReply('User: hi', settings(), { isContinue: false }), '');
        assert.equal(cleanUpReply('Bot: Hello there.', settings(), { isContinue: false }), 'Hello there.');
        const group = settings({ isGroup: true, groupMemberNames: ['Bot', 'Ann'] });
        assert.equal(cleanUpReply('Hello.\nAnn: me too', group, { isContinue: false }), 'Hello.');
    });

    test('ends at the instruct stop sequence and removes output sequences', () => {
        const instruct = { enabled: true, stop_sequence: '</s>', output_sequence: '<|assistant|>', sequences_as_stop_strings: true };
        assert.equal(cleanUpReply('<|assistant|>Hi.</s>junk', settings({ instruct }), { isContinue: false }), 'Hi.');
        assert.equal(cleanUpReply('Hi.</s>junk', settings({ instruct, mainApi: 'openai' }), { isContinue: false }), 'Hi.</s>junk');
    });

    test('collapses newlines and trailing spaces on each line', () => {
        assert.equal(cleanUpReply('a  \n\n\nb', settings({ collapseNewlines: true }), { isContinue: false }), 'a\nb');
    });

    test('cleans the whole message on continue without "Start Reply With"', () => {
        const s = settings({ replyBias: 'BIAS ' });
        const finished = finishReply(pending({ finish: s, isContinue: true, anchorContent: { mes: 'Hello', extra: {} } }), ' world.  ');
        assert.equal(finished.mes, 'Hello world.');
    });
});
