import { beforeAll, describe, expect, jest, test, mock } from 'bun:test';

const warnings = [{ kind: 'dropped', key: 'k', message: 'Dropped: a', entries: ['a'] }];
const summary = { itemization: { total: 42, tokenizer: null }, prompt_manager: { parts: [], overridden: [] } };
const frames = [
    { content: 'Hi' },
    { control: { warnings } },
    { control: { prompt_summary: summary } },
];

const showTokenizerWarnings = jest.fn();
const emit = jest.fn();
mock.module('../public/scripts/events.js', () => ({ event_types: { GENERATION_PROMPT: 'generation_prompt' }, eventSource: { emit } }));

mock.module('../public/scripts/request-headers.js', () => ({ getRequestHeaders: jest.fn(() => ({})) }));
mock.module('../public/scripts/generation-stop.js', () => ({
    beginServerGeneration: jest.fn(() => 'id'),
    endServerGeneration: jest.fn(),
    streamServerGeneration: jest.fn(),
    takeStopResult: jest.fn(),
}));
mock.module('../public/scripts/stored-report.js', () => ({ reportStored: jest.fn(), reportStoredHeader: jest.fn() }));
mock.module('../public/scripts/templates.js', () => ({ renderTemplateAsync: jest.fn() }));
mock.module('../public/scripts/popup.js', () => ({ Popup: { show: { text: jest.fn() } } }));
mock.module('../public/scripts/i18n.js', () => ({ t: (s) => String(s) }));
mock.module('../public/scripts/llamacpp-compact-stream.js', () => ({
    CompactStreamDecoder: class {
        push() { return frames; }
        flush() { return []; }
    },
    ResumableCompactStreamReader: class {
        constructor() { this.sent = false; }
        async read() {
            if (this.sent) return { done: true, value: undefined };
            this.sent = true;
            return { done: false, value: new Uint8Array([1]) };
        }
    },
}));
mock.module('../public/scripts/tokenizer-notices.js', () => ({ showTokenizerWarnings }));

let sendGeneration;

beforeAll(async () => {
    globalThis.fetch = jest.fn(async () => ({
        ok: true,
        headers: { get: (name) => ({ 'X-ST-Stream-Format': 'compact-v1', 'X-ST-Connection': 'textgenerationwebui' })[name] ?? null },
    }));
    ({ sendGeneration } = await import('../public/scripts/generation-request.js'));
});

describe('generation stream reader', () => {
    test('passes a {control:{warnings}} frame to showTokenizerWarnings', async () => {
        const generation = await sendGeneration({}, new AbortController().signal);
        expect(generation.connection).toBe('textgenerationwebui');
        const stream = generation.stream();
        while (!(await stream.next()).done) { /* drain */ }
        expect(showTokenizerWarnings).toHaveBeenCalledWith(warnings);
        expect(emit).toHaveBeenCalledWith('generation_prompt', summary);
    });

    test('takes prompt counts from a non-streaming generation response', async () => {
        globalThis.fetch = jest.fn(async () => ({
            ok: true,
            headers: { get: () => null },
            json: async () => ({ prompt_summary: summary }),
        }));
        emit.mockClear();
        await sendGeneration({}, new AbortController().signal);
        expect(emit).toHaveBeenCalledWith('generation_prompt', summary);
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });
});
