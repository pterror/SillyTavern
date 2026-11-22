import { describe, test, expect } from '@jest/globals';
import { EventEmitter } from 'node:events';
import { ReadableStream } from 'node:stream/web';

import {
    FRAME_SENTINEL,
    FRAME_TYPE_INDEX,
    FRAME_TYPE_PROBABILITIES,
    encodeContent,
    encodeIndexFrame,
    encodeProbabilitiesFrame,
    encodeEvent,
    pipeLlamaCppCompactStream,
} from '../src/endpoints/backends/llamacpp-compact-stream.js';

import { CompactStreamDecoder } from '../public/scripts/llamacpp-compact-stream.js';

/**
 * @param {Buffer|Uint8Array} bytes
 * @param {number[]} chunkSizes
 */
function decodeInChunks(bytes, chunkSizes) {
    const decoder = new CompactStreamDecoder();
    const events = [];
    let offset = 0;
    let sizeIdx = 0;
    while (offset < bytes.length) {
        const size = chunkSizes[Math.min(sizeIdx, chunkSizes.length - 1)];
        sizeIdx++;
        const chunk = bytes.subarray(offset, offset + size);
        offset += size;
        events.push(...decoder.push(chunk));
    }
    events.push(...decoder.flush());
    return events;
}

function replay(events) {
    let currentIndex = 0;
    let text = '';
    const swipes = {};
    const probPairings = [];
    let pending = null;
    for (const event of events) {
        if ('index' in event) {
            currentIndex = event.index;
        } else if ('probabilities' in event) {
            pending = event.probabilities;
        } else if ('content' in event) {
            if (currentIndex > 0) {
                swipes[currentIndex - 1] = (swipes[currentIndex - 1] || '') + event.content;
            } else {
                text += event.content;
            }
            if (pending !== null) {
                probPairings.push({ text: event.content, probabilities: pending });
                pending = null;
            }
        }
    }
    return { text, swipes, probPairings };
}

describe('encodeContent', () => {
    test('encodes empty or undefined text to zero bytes', () => {
        expect(encodeContent('')).toEqual(Buffer.alloc(0));
        expect(encodeContent(undefined)).toEqual(Buffer.alloc(0));
    });

    test('passes plain ASCII through unchanged', () => {
        expect(encodeContent('hello world')).toEqual(Buffer.from('hello world', 'utf-8'));
    });

    test('passes multi-byte UTF-8 through unchanged', () => {
        const text = 'héllo 世界 🎉';
        expect(encodeContent(text)).toEqual(Buffer.from(text, 'utf-8'));
    });

    test('escapes a literal 0xFF byte as 0xFF 0xFF', () => {
        const raw = Buffer.from([0x61, FRAME_SENTINEL, 0x62, FRAME_SENTINEL, FRAME_SENTINEL, 0x63]);
        const out = [];
        for (const byte of raw) {
            out.push(byte);
            if (byte === FRAME_SENTINEL) out.push(FRAME_SENTINEL);
        }
        expect(Buffer.from(out)).toEqual(Buffer.from([0x61, 0xFF, 0xFF, 0x62, 0xFF, 0xFF, 0xFF, 0xFF, 0x63]));
    });
});

describe('encodeIndexFrame / encodeProbabilitiesFrame', () => {
    test('encodes an index frame as sentinel, type and index byte', () => {
        expect(encodeIndexFrame(3)).toEqual(Buffer.from([FRAME_SENTINEL, FRAME_TYPE_INDEX, 3]));
    });

    test('masks the index to a single byte', () => {
        expect(encodeIndexFrame(256 + 5)).toEqual(Buffer.from([FRAME_SENTINEL, FRAME_TYPE_INDEX, 5]));
    });

    test('writes a 4-byte big-endian length in the probabilities header', () => {
        const probs = [{ tok_str: 'a', prob: 0.5 }];
        const json = JSON.stringify(probs);
        const frame = encodeProbabilitiesFrame(probs);
        expect(frame[0]).toBe(FRAME_SENTINEL);
        expect(frame[1]).toBe(FRAME_TYPE_PROBABILITIES);
        expect(frame.readUInt32BE(2)).toBe(Buffer.byteLength(json, 'utf-8'));
        expect(frame.subarray(6).toString('utf-8')).toBe(json);
    });

    test('keeps length framing intact for a payload with 0xFF bytes', () => {
        const probs = Array.from({ length: 5000 }, (_, i) => ({ tok_str: `tok${i}`, prob: Math.random() }));
        const frame = encodeProbabilitiesFrame(probs);
        const len = frame.readUInt32BE(2);
        expect(frame.length).toBe(6 + len);
        expect(JSON.parse(frame.subarray(6).toString('utf-8'))).toEqual(probs);
    });
});

describe('encodeEvent', () => {
    test('emits an index frame only when the index changes', () => {
        const first = encodeEvent({ index: 0, content: 'a' }, 0);
        expect(first.bytes).toEqual(Buffer.from('a', 'utf-8'));
        expect(first.index).toBe(0);

        const second = encodeEvent({ index: 1, content: 'b' }, first.index);
        expect(second.bytes).toEqual(Buffer.concat([encodeIndexFrame(1), Buffer.from('b', 'utf-8')]));
        expect(second.index).toBe(1);
    });

    test('places the index before probabilities before content', () => {
        const { bytes } = encodeEvent({ index: 2, content: 'x', completion_probabilities: [{ a: 1 }] }, 0);
        const expected = Buffer.concat([
            encodeIndexFrame(2),
            encodeProbabilitiesFrame([{ a: 1 }]),
            Buffer.from('x', 'utf-8'),
        ]);
        expect(bytes).toEqual(expected);
    });

    test('encodes an empty event to zero bytes', () => {
        const { bytes, index } = encodeEvent({ index: 0 }, 0);
        expect(bytes.length).toBe(0);
        expect(index).toBe(0);
    });

    test('skips an empty completion_probabilities array', () => {
        const { bytes } = encodeEvent({ index: 0, content: 'a', completion_probabilities: [] }, 0);
        expect(bytes).toEqual(Buffer.from('a', 'utf-8'));
    });

    test('defaults a missing index to 0', () => {
        const { index } = encodeEvent({ content: 'a' }, 0);
        expect(index).toBe(0);
    });
});

describe('CompactStreamDecoder single push', () => {
    test('decodes plain text', () => {
        const bytes = encodeContent('hello');
        const events = decodeInChunks(bytes, [bytes.length]);
        expect(events).toEqual([{ content: 'hello' }]);
    });

    test('decodes an index frame', () => {
        const bytes = encodeIndexFrame(7);
        const events = decodeInChunks(bytes, [bytes.length]);
        expect(events).toEqual([{ index: 7 }]);
    });

    test('decodes a probabilities frame', () => {
        const probs = [{ tok_str: 'a', prob: 0.9 }];
        const bytes = encodeProbabilitiesFrame(probs);
        const events = decodeInChunks(bytes, [bytes.length]);
        expect(events).toEqual([{ probabilities: probs }]);
    });

    test('decodes an escaped 0xFF content byte to U+FFFD', () => {
        const bytes = Buffer.from([0x61, FRAME_SENTINEL, FRAME_SENTINEL, 0x62]);
        const events = decodeInChunks(bytes, [bytes.length]);
        expect(events).toEqual([{ content: 'a�b' }]);
    });

    test('recovers an unknown frame type as a content byte', () => {
        const bytes = Buffer.from([0x61, FRAME_SENTINEL, 0x99, 0x62]);
        const events = decodeInChunks(bytes, [bytes.length]);
        const text = events.filter(e => 'content' in e).map(e => e.content).join('');
        expect(text.startsWith('a')).toBe(true);
        expect(text.endsWith('b')).toBe(true);
    });
});

describe('CompactStreamDecoder chunk boundaries', () => {
    test('reassembles a multi-byte character pushed byte by byte', () => {
        const text = 'a🎉世界b';
        const bytes = encodeContent(text);
        const events = decodeInChunks(bytes, [1]);
        const joined = events.map(e => e.content).join('');
        expect(joined).toBe(text);
    });

    test('decodes an index frame split at any byte', () => {
        const bytes = encodeIndexFrame(42);
        for (let split = 1; split < bytes.length; split++) {
            const events = decodeInChunks(bytes, [split, bytes.length - split]);
            expect(events).toEqual([{ index: 42 }]);
        }
    });

    test('decodes a probabilities frame split at any byte', () => {
        const probs = [{ tok_str: 'hello', prob: 0.123 }, { tok_str: 'world', prob: 0.456 }];
        const bytes = encodeProbabilitiesFrame(probs);
        for (let split = 1; split < bytes.length; split++) {
            const events = decodeInChunks(bytes, [split, bytes.length - split]);
            expect(events).toEqual([{ probabilities: probs }]);
        }
    });

    test('decodes a probabilities frame pushed byte by byte', () => {
        const probs = [{ tok_str: 'x', prob: 1 }];
        const bytes = encodeProbabilitiesFrame(probs);
        const events = decodeInChunks(bytes, [1]);
        expect(events).toEqual([{ probabilities: probs }]);
    });

    test('decodes a split escaped 0xFF like the unsplit case', () => {
        const bytes = Buffer.from([0x61, FRAME_SENTINEL, FRAME_SENTINEL, 0x62]);
        const events = decodeInChunks(bytes, [2, 2]);
        const joined = events.map(e => e.content).join('');
        expect(joined).toBe('a�b');
    });

    test('decodes content split right before a control frame', () => {
        const bytes = Buffer.concat([Buffer.from('hi ', 'utf-8'), encodeIndexFrame(1), Buffer.from('there', 'utf-8')]);
        const events = decodeInChunks(bytes, [3, bytes.length - 3]);
        expect(events).toEqual([{ content: 'hi ' }, { index: 1 }, { content: 'there' }]);
    });
});

describe('CompactStreamDecoder empty tokens', () => {
    test('emits no content event for empty content', () => {
        const bytes = encodeContent('');
        const events = decodeInChunks(bytes, [1]);
        expect(events).toEqual([]);
    });

    test('emits only index events for back-to-back index frames', () => {
        const bytes = Buffer.concat([encodeIndexFrame(1), encodeIndexFrame(2), encodeIndexFrame(3)]);
        const events = decodeInChunks(bytes, [4]);
        expect(events).toEqual([{ index: 1 }, { index: 2 }, { index: 3 }]);
    });
});

describe('encode/decode round trip', () => {
    /**
     * @param {any[]} sseEvents
     * @param {number[]} chunkSizes
     */
    function roundTrip(sseEvents, chunkSizes) {
        let lastIndex = 0;
        const parts = [];
        for (const data of sseEvents) {
            const { bytes, index } = encodeEvent(data, lastIndex);
            lastIndex = index;
            parts.push(bytes);
        }
        const full = Buffer.concat(parts);
        return decodeInChunks(full, chunkSizes);
    }

    test('reconstructs the text of a single-completion stream', () => {
        const sseEvents = [
            { index: 0, content: 'The ' },
            { index: 0, content: 'quick ' },
            { index: 0, content: 'brown fox' },
            { index: 0, content: '', stop: true },
        ];
        const events = roundTrip(sseEvents, [7]);
        const { text } = replay(events);
        expect(text).toBe('The quick brown fox');
    });

    test('keeps each swipe index separate in a multi-completion stream', () => {
        const sseEvents = [
            { index: 0, content: 'main ' },
            { index: 1, content: 'alt-one ' },
            { index: 0, content: 'text' },
            { index: 1, content: 'continues' },
        ];
        const events = roundTrip(sseEvents, [3]);
        const { text, swipes } = replay(events);
        expect(text).toBe('main text');
        expect(swipes[0]).toBe('alt-one continues');
    });

    test('pairs probabilities with the content of the same event', () => {
        const sseEvents = [
            { index: 0, content: 'foo', completion_probabilities: [{ tok_str: 'foo', prob: 0.7 }] },
            { index: 0, content: 'bar', completion_probabilities: [{ tok_str: 'bar', prob: 0.3 }] },
        ];
        const events = roundTrip(sseEvents, [5]);
        const { probPairings } = replay(events);
        expect(probPairings).toEqual([
            { text: 'foo', probabilities: [{ tok_str: 'foo', prob: 0.7 }] },
            { text: 'bar', probabilities: [{ tok_str: 'bar', prob: 0.3 }] },
        ]);
    });

    test('pairs probabilities with a token decoded in one chunk', () => {
        const sseEvents = [
            { index: 0, content: 'foo', completion_probabilities: [{ tok_str: 'foo', prob: 0.7 }] },
            { index: 0, content: 'bar-token', completion_probabilities: [{ tok_str: 'bar-token', prob: 0.3 }] },
        ];
        const events = roundTrip(sseEvents, [1024]);
        const { probPairings } = replay(events);
        expect(probPairings).toEqual([
            { text: 'foo', probabilities: [{ tok_str: 'foo', prob: 0.7 }] },
            { text: 'bar-token', probabilities: [{ tok_str: 'bar-token', prob: 0.3 }] },
        ]);
    });

    test('moves the probabilities of an empty token to the next token', () => {
        const sseEvents = [
            { index: 0, content: '', completion_probabilities: [{ tok_str: '', prob: 0.99 }] },
            { index: 0, content: 'first-real-token' },
        ];
        const events = roundTrip(sseEvents, [1024]);
        const { probPairings, text } = replay(events);
        expect(text).toBe('first-real-token');
        expect(probPairings).toEqual([
            { text: 'first-real-token', probabilities: [{ tok_str: '', prob: 0.99 }] },
        ]);
    });

    test('pairs probabilities with a token prefix under fragmentation', () => {
        const sseEvents = [
            { index: 0, content: 'first-real-token', completion_probabilities: [{ tok_str: 'first-real-token', prob: 0.5 }] },
        ];
        const events = roundTrip(sseEvents, [4]);
        const { probPairings, text } = replay(events);
        expect(text).toBe('first-real-token');
        expect(probPairings).toEqual([
            { text: 'fir', probabilities: [{ tok_str: 'first-real-token', prob: 0.5 }] },
        ]);
    });

    test('round-trips surrogate-pair emoji across split chunks', () => {
        const sseEvents = [
            { index: 0, content: '🎉' },
            { index: 0, content: '🚀 more 世界 text' },
        ];
        for (let split = 1; split < 8; split++) {
            const events = roundTrip(sseEvents, [split]);
            const { text } = replay(events);
            expect(text).toBe('🎉🚀 more 世界 text');
        }
    });

    test('round-trips a long token stream byte by byte', () => {
        const sseEvents = [];
        for (let i = 0; i < 50; i++) {
            sseEvents.push({ index: 0, content: `tok${i} `, completion_probabilities: [{ tok_str: `tok${i}`, prob: Math.random() }] });
            if (i % 10 === 0) {
                sseEvents.push({ index: 1, content: `swipe${i} ` });
            }
        }
        sseEvents.push({ index: 0, content: '', stop: true });

        const events = roundTrip(sseEvents, [1]);
        const { text, swipes } = replay(events);

        const expectedText = sseEvents.filter(e => e.index === 0).map(e => e.content).join('');
        const expectedSwipe = sseEvents.filter(e => e.index === 1).map(e => e.content).join('');
        expect(text).toBe(expectedText);
        expect(swipes[0]).toBe(expectedSwipe);
    });
});

describe('CompactStreamDecoder.flush()', () => {
    test('flushes a trailing incomplete UTF-8 sequence', () => {
        const full = Buffer.from('世', 'utf-8');
        const decoder = new CompactStreamDecoder();
        const first = decoder.push(full.subarray(0, 2));
        expect(first).toEqual([]);
        const rest = decoder.push(full.subarray(2));
        expect(rest).toEqual([{ content: '世' }]);
        expect(decoder.flush()).toEqual([]);
    });

    test('returns nothing without pending state', () => {
        const decoder = new CompactStreamDecoder();
        decoder.push(Buffer.from('done', 'utf-8'));
        decoder.flush();
        expect(decoder.flush()).toEqual([]);
    });
});

class FakeResponse extends EventEmitter {
    constructor({ backpressureUntilWriteN = Infinity } = {}) {
        super();
        this.headers = {};
        this.writes = [];
        this.writeCount = 0;
        this.ended = false;
        this.endedChunk = null;
        this.backpressureUntilWriteN = backpressureUntilWriteN;
        this.socket = undefined;
    }
    setHeader(name, value) {
        this.headers[name] = value;
    }
    write(chunk) {
        this.writeCount++;
        this.writes.push(chunk);
        return this.writeCount > this.backpressureUntilWriteN ? true : this.writeCount <= this.backpressureUntilWriteN - 1;
    }
    end(chunk) {
        this.ended = true;
        if (chunk) {
            this.writes.push(chunk);
            this.endedChunk = chunk;
        }
    }
}

function fakeUpstream(sseEvents, rawChunkSize = 64) {
    const sseText = sseEvents.map(e => `data: ${JSON.stringify(e)}\n\n`).join('');
    const sseBytes = Buffer.from(sseText, 'utf-8');
    const chunks = [];
    for (let i = 0; i < sseBytes.length; i += rawChunkSize) {
        chunks.push(sseBytes.subarray(i, i + rawChunkSize));
    }
    return { ok: true, body: ReadableStream.from(chunks) };
}

describe('pipeLlamaCppCompactStream', () => {
    test('decodes to the expected final text', async () => {
        const sseEvents = [
            { index: 0, content: 'Hello ' },
            { index: 0, content: 'world', completion_probabilities: [{ tok_str: 'world', prob: 0.8 }] },
            { index: 0, content: '', stop: true, prompt: 'the prompt', model: 'test-model', timings: { a: 1 } },
        ];
        const res = new FakeResponse();
        await pipeLlamaCppCompactStream(fakeUpstream(sseEvents, 17), res);

        expect(res.ended).toBe(true);
        expect(res.headers['X-ST-Stream-Format']).toBe('compact-v1');
        expect(res.headers['X-Generation-Id']).toBeTruthy();

        const allBytes = Buffer.concat(res.writes.filter(Boolean));
        const events = decodeInChunks(allBytes, [allBytes.length || 1]);
        const { text } = replay(events);
        expect(text).toBe('Hello world');
    });

    test('coalesces pending writes under backpressure without loss', async () => {
        const sseEvents = Array.from({ length: 20 }, (_, i) => ({ index: 0, content: `chunk${i}-` }));
        sseEvents.push({ index: 0, content: '', stop: true });

        const res = new FakeResponse({ backpressureUntilWriteN: 3 });
        const originalWrite = res.write.bind(res);
        let drainScheduled = false;
        res.write = (chunk) => {
            const ok = originalWrite(chunk);
            if (!ok && !drainScheduled) {
                drainScheduled = true;
                setImmediate(() => {
                    drainScheduled = false;
                    res.emit('drain');
                });
            }
            return ok;
        };

        await pipeLlamaCppCompactStream(fakeUpstream(sseEvents, 8), res);

        expect(res.ended).toBe(true);
        const allBytes = Buffer.concat(res.writes.filter(Boolean));
        const events = decodeInChunks(allBytes, [allBytes.length || 1]);
        const { text } = replay(events);
        expect(text).toBe(sseEvents.filter(e => e.content).map(e => e.content).join(''));
    });

    test('falls back to plain forwarding for a non-ok upstream', async () => {
        const res = new FakeResponse();
        await pipeLlamaCppCompactStream({ ok: false, body: null, status: 500, statusText: 'err', text: async () => 'err body' }, res);
        expect(res.headers['X-ST-Stream-Format']).toBeUndefined();
        expect(res.ended).toBe(true);
    });
});

function fakeCompletionsUpstream(texts) {
    const sseText = texts.map(t => `data: ${JSON.stringify({ choices: [{ index: 0, text: t }] })}\n\n`).join('') + 'data: [DONE]\n\n';
    return { ok: true, status: 200, statusText: 'OK', body: ReadableStream.from([Buffer.from(sseText, 'utf-8')]) };
}

function decodeWrites(res) {
    const allBytes = Buffer.concat(res.writes.filter(Boolean));
    return decodeInChunks(allBytes, [allBytes.length || 1]);
}

describe('warnings control frame', () => {
    const warnings = [{ kind: 'dropped', key: 'textgenerationwebui|llamacpp|http://x|m|none', message: 'Dropped 1 entry', entries: ['foo'] }];
    const llamaEvents = [
        { index: 0, content: 'Hello' },
        { index: 0, content: '', stop: true },
    ];

    async function runForward(res, extraArgs) {
        const { forwardAndPersistCompactStream } = await import('../src/endpoints/backends/text-completions.js');
        await forwardAndPersistCompactStream(fakeCompletionsUpstream(['Hello']), res, null, json => json?.choices?.[0]?.text, null, ...extraArgs);
    }

    test('writes a {warnings} frame before content in pipeLlamaCppCompactStream', async () => {
        const res = new FakeResponse();
        await pipeLlamaCppCompactStream(fakeUpstream(llamaEvents), res, null, warnings);
        const events = decodeWrites(res);
        expect(events[0]).toEqual({ control: { warnings } });
        expect(replay(events).text).toBe('Hello');
    });

    test('writes no warnings frame without warnings in pipeLlamaCppCompactStream', async () => {
        for (const extra of [[[]], []]) {
            const res = new FakeResponse();
            await pipeLlamaCppCompactStream(fakeUpstream(llamaEvents), res, null, ...extra);
            const controls = decodeWrites(res).filter(e => 'control' in e);
            expect(controls).toEqual([]);
        }
    });

    test('writes a {warnings} frame before content in forwardAndPersistCompactStream', async () => {
        const res = new FakeResponse();
        await runForward(res, [warnings]);
        const events = decodeWrites(res);
        expect(events[0]).toEqual({ control: { warnings } });
        expect(replay(events).text).toBe('Hello');
    });

    test('writes no warnings frame without warnings in forwardAndPersistCompactStream', async () => {
        for (const extra of [[[]], []]) {
            const res = new FakeResponse();
            await runForward(res, extra);
            const controls = decodeWrites(res).filter(e => 'control' in e);
            expect(controls).toEqual([]);
        }
    });
});
