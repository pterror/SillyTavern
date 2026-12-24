import type { ActionAnswer } from './index.ts';

// The format of everything on a window's connection. Nothing else reads or writes frames.
//
// Text frames start with a letter: `h` hello or welcome, `p` ping, `a` receipt, `m` a numbered message.
// Binary frames are pieces of a file, or of a numbered message too large for one frame: number (u32), flags (u8), bytes.

export const PIECE_BYTES = 16 * 1024;
const HEAD_BYTES = 5;
const LAST = 1;
const FILE = 2;
const UNREADABLE = 4;

// Which numbered messages an end has: every number up to `to`, and those in `more`.
export type Got = { to: number; more: number[] };

// The page's first frame. `csrf`: as in `X-CSRF-Token`. `tab`: tells two browser tabs with one session apart.
// `resume`: the window the page was connected to, and what it got from it.
export type Hello = {
    csrf: string;
    session: string;
    tab: string;
    device: string | null;
    resume: { window: string; got: Got } | null;
};

// The server's first frame. `held`: another browser tab has the session; the server sends nothing else. `resumed`: the
// server still had the window, and `got` is what it had received from the page.
export type Welcome = { held: true } | { held: false; window: string; resumed: boolean; got: Got };

// `id`: made by the page; an action sent again with the same id isn't done twice. `again`: sent before, in a window the
// server no longer has. `file.number`: of the file sent with it, which can arrive later.
export type ActionMessage = {
    id: string;
    again?: true;
    session: string;
    type: string;
    payload: unknown;
    file?: { number: number; name: string; type: string; size: number };
};

export type AnswerMessage = { type: 'answer'; id: string; answer: ActionAnswer };

export type Frame =
    | { kind: 'hello'; value: unknown }
    | { kind: 'ping' }
    | { kind: 'receipt'; bytes: number; got: Got }
    | { kind: 'message'; number: number; value: unknown }
    | { kind: 'piece'; number: number; last: boolean; file: boolean; unreadable: boolean; bytes: Uint8Array };

// Codes the server closes with. `login`: the login or CSRF token isn't valid, or no longer. `replaced`: the window has
// a newer connection. `slow`: too much was waiting for the page.
export const CLOSE = { invalid: 4400, login: 4401, silent: 4408, replaced: 4409, slow: 4413 };

// The page closes with it to come back to the same window. After any other clean close, the server drops the window.
export const CLOSE_RETURNING = 4000;

export const helloFrame = (value: Hello | Welcome): string => `h${JSON.stringify(value)}`;
export const pingFrame = (): string => 'p';
export const receiptFrame = (bytes: number, got: Got): string => `a${[bytes, got.to, ...got.more].join(' ')}`;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const encodeMessage = (value: unknown): Uint8Array => encoder.encode(JSON.stringify(value));
export const decodeMessage = (bytes: Uint8Array): unknown => JSON.parse(decoder.decode(bytes));
export const messageFrame = (number: number, encoded: Uint8Array): string => `m${number} ${decoder.decode(encoded)}`;

// `unreadable`: the file couldn't be read to its end; this piece is its last.
export type PieceFlags = { last: boolean; file?: boolean; unreadable?: boolean };

export function pieceFrame(number: number, flags: PieceFlags, bytes: Uint8Array): Uint8Array {
    const { last, file = false, unreadable = false } = flags;
    const frame = new Uint8Array(HEAD_BYTES + bytes.length);
    new DataView(frame.buffer).setUint32(0, number);
    frame[4] = (last ? LAST : 0) | (file ? FILE : 0) | (unreadable ? UNREADABLE : 0);
    frame.set(bytes, HEAD_BYTES);
    return frame;
}

// Throws on anything that isn't a frame of this format.
export function readFrame(data: string | Uint8Array): Frame {
    if (typeof data !== 'string') {
        if (data.length < HEAD_BYTES) throw new Error('piece without a head');
        const number = new DataView(data.buffer, data.byteOffset).getUint32(0);
        const flags = data[4]!;
        return {
            kind: 'piece',
            number,
            last: (flags & LAST) !== 0,
            file: (flags & FILE) !== 0,
            unreadable: (flags & UNREADABLE) !== 0,
            bytes: data.subarray(HEAD_BYTES),
        };
    }
    const rest = data.slice(1);
    switch (data.slice(0, 1)) {
        case 'h':
            return { kind: 'hello', value: JSON.parse(rest) as unknown };
        case 'p':
            return { kind: 'ping' };
        case 'a': {
            const [bytes, to, ...more] = rest.split(' ').map(Number);
            if (bytes === undefined || to === undefined || ![bytes, to, ...more].every(Number.isSafeInteger))
                throw new Error('invalid receipt');
            return { kind: 'receipt', bytes, got: { to, more } };
        }
        case 'm': {
            const space = rest.indexOf(' ');
            const number = Number(rest.slice(0, space));
            if (space < 1 || !Number.isSafeInteger(number)) throw new Error('message without a number');
            return { kind: 'message', number, value: JSON.parse(rest.slice(space + 1)) as unknown };
        }
        default:
            throw new Error('unknown frame');
    }
}
