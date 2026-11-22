import assert from 'node:assert/strict';
import { describe, test } from 'node:test';


const { cleanUpReply, trimToEndSentence } = await import('./reply-cleanup.js');
const { finishReply, splitReasoningBlock, noteReplyReasoning, noteReplyText, extractReasoningFromData, extractReasoningSignatureFromData } = await import('./reply-reasoning.js');
const { reasoningOf } = await import('../public/scripts/reasoning-block.js');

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
        assert.deepEqual(splitReasoningBlock('\n<think>\nplan\n</think>\n\nHello', s, false), { reasoning: 'plan', content: 'Hello' });
    });

    test('splits mixed-case tags complete or streamed', () => {
        for (const streamed of [false, true]) {
            assert.deepEqual(splitReasoningBlock('<THINK>Plan</ThInK>Answer', s, streamed), { reasoning: 'Plan', content: 'Answer' });
        }
        assert.deepEqual(splitReasoningBlock('<ThInK>Plan', s, true), { reasoning: 'Plan', content: '' });
        const p = pending();
        noteReplyText(p, '<THINK>Plan</Th');
        noteReplyText(p, '<THINK>Plan</ThInK>Answer');
        const finished = finishReply(p, '<THINK>Plan</ThInK>Answer');
        assert.equal(finished.mes, 'Answer');
        assert.equal(reasoningOf(finished.extra), 'Plan');
        assert.equal(typeof finished.extra.reasoning_duration, 'number');
    });

    test('does not split a block that is not at the start', () => {
        assert.equal(splitReasoningBlock('Hi <think>x</think> there', s, false), null);
    });

    test('treats an unclosed block as reasoning only when streamed', () => {
        assert.equal(splitReasoningBlock('<think>still thinking', s, false), null);
        assert.deepEqual(splitReasoningBlock('<think>still thinking', s, true), { reasoning: 'still thinking', content: '' });
    });

    test('matches a custom prefix and suffix literally', () => {
        const custom = { prefix: '<|channel>thought', suffix: '<channel|>', trimSpaces: true };
        assert.deepEqual(splitReasoningBlock('<|channel>thought\nweighing it\n<channel|>Answer.', custom, false), { reasoning: 'weighing it', content: 'Answer.' });
        assert.deepEqual(splitReasoningBlock('<|channel>thought\nweighing it\n<channel|>Answer.', custom, true), { reasoning: 'weighing it', content: 'Answer.' });
    });

    test('keeps spaces with trim_spaces off', () => {
        assert.deepEqual(splitReasoningBlock('<think> a </think> b ', { ...s, trimSpaces: false }, false), { reasoning: ' a ', content: ' b ' });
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
