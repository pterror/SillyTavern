import { expect, test } from 'vite-plus/test';
import { Link } from './link.ts';
import type { FileSink } from './link.ts';
import { PIECE_BYTES, readFrame } from './wire.ts';

const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

type Line = { cut(): void; frames: (string | Uint8Array)[] };

// Connects both ends. `passes`: whether a frame from `a` to `b` arrives; the first that doesn't loses the connection.
async function connect(a: Link, b: Link, passes: (frame: string | Uint8Array) => boolean = () => true): Promise<Line> {
    const [gotA, gotB] = [a.got, b.got];
    const line = { up: true, frames: [] as (string | Uint8Array)[] };
    const cut = () => {
        line.up = false;
        a.detach();
        b.detach();
    };
    const toA = (frame: string | Uint8Array) => {
        queueMicrotask(() => {
            if (line.up) a.take(frame);
        });
    };
    const toB = (frame: string | Uint8Array) => {
        queueMicrotask(() => {
            if (!line.up) return;
            if (!passes(frame)) {
                cut();
                return;
            }
            line.frames.push(frame);
            b.take(frame);
        });
    };
    a.attach({ send: toB }, gotB);
    b.attach({ send: toA }, gotA);
    await settled();
    return { cut, frames: line.frames };
}

test('messages of one lane arrive in the order sent, and each once, however often the connection is lost', async () => {
    const got: unknown[] = [];
    const a = new Link({ receive: () => {} });
    const b = new Link({ receive: (message) => got.push(message) });
    const sent = Array.from({ length: 60 }, (_, i) => ({ i, text: 'x'.repeat(i % 7 === 0 ? 3 * PIECE_BYTES : 10) }));
    for (const message of sent) a.send(message, { lane: 'one' });
    for (let lost = 0; lost < 12; lost++) {
        let left = 9;
        const line = await connect(a, b, () => left-- > 0);
        line.cut();
    }
    await connect(a, b);
    expect(got).toEqual(sent);
    expect(a.keptBytes('one')).toBe(0);
});

test('what arrived but was not confirmed is not delivered again', async () => {
    const got: unknown[] = [];
    let confirmed = 0;
    const a = new Link({ receive: () => {} });
    const b = new Link({ receive: (message) => got.push(message) });
    a.send('one', { lane: 'x', confirmed: () => confirmed++ });
    const line = await connect(a, b);
    expect([got, confirmed]).toEqual([['one'], 0]);
    line.cut();
    const again = await connect(a, b);
    expect([got, confirmed, again.frames]).toEqual([['one'], 1, []]);
});

test('a small message overtakes a large one of another lane, not one of its own', async () => {
    const got: unknown[] = [];
    const a = new Link({ receive: () => {} });
    const b = new Link({ receive: (message) => got.push((message as string).slice(0, 5)) });
    a.send('large'.padEnd(40 * PIECE_BYTES), { lane: 'one' });
    a.send('after', { lane: 'one' });
    a.send('small', { lane: 'two' });
    const { frames } = await connect(a, b);
    expect(got).toEqual(['small', 'large', 'after']);
    const at = frames.map(readFrame).findIndex((frame) => frame.kind === 'message');
    expect(at).toBeLessThan(3);
});

test('hands the carrier only a limited amount while the other end confirms nothing', async () => {
    let handed = 0;
    const a = new Link({ receive: () => {} });
    a.attach({ send: (frame) => void (handed += frame.length) }, { to: 0, more: [] });
    let roomy = false;
    a.send('x'.repeat(4 * 1024 * 1024), { lane: 'views' });
    void a.room().then(() => (roomy = true));
    await settled();
    expect(handed).toBeLessThan(100 * 1024);
    expect(roomy).toBe(false);
    a.close();
    await settled();
    expect(roomy).toBe(true);
});

// Collects a file; `log` gets how each try ended.
function collecting() {
    const parts: Uint8Array[] = [];
    const log: string[] = [];
    const sink = (): FileSink => {
        parts.length = 0;
        return {
            write: (bytes) => void parts.push(bytes.slice()),
            end: () => void log.push('end'),
            drop: () => void log.push('drop'),
            fail: () => void log.push('fail'),
        };
    };
    return { sink, log, size: () => parts.reduce((sum, part) => sum + part.length, 0) };
}

test('a file starts over after a lost connection, and messages pass it', async () => {
    const got: unknown[] = [];
    const files = collecting();
    const a = new Link({ receive: () => {} });
    const b = new Link({ receive: (message) => got.push(message), file: files.sink });
    const size = 20 * PIECE_BYTES + 1;
    const read = async (start: number, end: number) => new Uint8Array(end - start).fill(7);
    a.sendFile({ size, read }, { lane: 'files' });
    a.send('small', { lane: 'x' });
    let left = 10;
    await connect(a, b, () => left-- > 0);
    expect([got, files.log]).toEqual([['small'], ['drop']]);
    await connect(a, b);
    expect([files.log, files.size()]).toEqual([['drop', 'end'], size]);
});

test('tells the other end about a file that cannot be read', async () => {
    const files = collecting();
    const a = new Link({ receive: () => {} });
    const b = new Link({ receive: () => {}, file: files.sink });
    const read = async (start: number) => {
        if (start > 0) throw new Error('gone');
        return new Uint8Array(PIECE_BYTES);
    };
    a.sendFile({ size: 3 * PIECE_BYTES, read }, { lane: 'files' });
    await connect(a, b);
    expect(files.log).toEqual(['fail']);
});

test('refuses frames that are not of the format, and messages larger than allowed', async () => {
    const link = new Link({ receive: () => {}, maxMessageBytes: PIECE_BYTES });
    for (const frame of ['', 'x', 'm', 'm1', 'mx {}', 'a', 'a1', 'a1 x', 'h{}', new Uint8Array(3)])
        expect(() => {
            link.take(frame);
        }, String(frame)).toThrow();
    const b = new Link({ receive: () => {} });
    b.send('x'.repeat(3 * PIECE_BYTES), { lane: 'x' });
    const frames: (string | Uint8Array)[] = [];
    b.attach({ send: (frame) => void frames.push(frame) }, { to: 0, more: [] });
    await settled();
    expect(() => {
        for (const frame of frames) link.take(frame);
    }).toThrow('too large');
});
