import {
    PIECE_BYTES,
    decodeMessage,
    encodeMessage,
    messageFrame,
    pieceFrame,
    pingFrame,
    readFrame,
    receiptFrame,
} from './wire.ts';
import type { Frame, Got } from './wire.ts';

export type Carrier = { send(frame: string | Uint8Array): void };

// `read` gives the bytes from `start` to `end`.
export type FileSource = { size: number; read(start: number, end: number): Promise<Uint8Array> };
// Takes a file as it arrives. `drop`: the connection was lost; the file comes again from its start, to a new sink.
// `fail`: the other end can't read the file, so it won't come.
export type FileSink = { write(bytes: Uint8Array): void; end(): void; drop(): void; fail(): void };

export type LinkOptions = {
    receive: (message: unknown) => void;
    // Without it, an arriving file is an error.
    file?: (number: number) => FileSink;
    maxMessageBytes?: number;
};

export type SendOptions = {
    // Messages of one lane arrive in the order sent. Lanes take turns by piece, so a large message delays only its own.
    lane: string;
    // Called once the other end has the message.
    confirmed?: () => void;
};

type Outgoing = {
    number: number;
    lane: string;
    size: number;
    content: Uint8Array | FileSource;
    // Bytes handed to the current carrier.
    sent: number;
    confirmed: (() => void) | undefined;
};

type Piece = Extract<Frame, { kind: 'piece' }>;
type Arriving = { size: number; parts: Uint8Array[] };

const RECEIPT_AFTER_BYTES = 16 * 1024;
const RECEIPT_AFTER_MS = 1000;
const MIN_UNDERWAY = 32 * 1024;
const START_UNDERWAY = 64 * 1024;
const MAX_UNDERWAY = 8 * 1024 * 1024;
const TRIP_KEPT_MS = 30_000;
const ROOM_BYTES = 64 * 1024;

// One end of a window's connection, over any number of carriers, one after the other. A message is kept until the other
// end confirms it and sent again on the next carrier, so each arrives exactly once, whatever happens to a carrier.
export class Link {
    readonly #options: LinkOptions;
    #carrier: Carrier | null = null;
    #closed = false;

    #last = 0;
    readonly #kept = new Map<number, Outgoing>();
    readonly #lanes = new Map<string, Outgoing[]>();
    readonly #keptBytes = new Map<string, number>();
    #queuedBytes = 0;
    #pumping = false;
    #waiting: (() => void)[] = [];

    // `limit`: how much may be underway, about twice what the line holds at its measured speed. The line stays full,
    // and little queues in network buffers ahead of a new small message.
    #sentBytes = 0;
    #arrivedBytes = 0;
    #limit = START_UNDERWAY;
    #marks: { sent: number; arrived: number; time: number }[] = [];
    #trip = Infinity;
    #tripAt = 0;
    #speed = 0;

    #gotTo = 0;
    readonly #gotMore = new Set<number>();
    readonly #messages = new Map<number, Arriving>();
    readonly #files = new Map<number, FileSink>();
    #gotBytes = 0;
    #confirmedBytes = 0;
    #receiptTimer: ReturnType<typeof setTimeout> | null = null;

    // When the last frame arrived and left, by `performance.now()`.
    heardAt = performance.now();
    spokeAt = performance.now();

    constructor(options: LinkOptions) {
        this.#options = options;
    }

    get attached(): boolean {
        return this.#carrier !== null;
    }

    get got(): Got {
        return { to: this.#gotTo, more: [...this.#gotMore] };
    }

    // Bytes of the lane's messages the other end hasn't confirmed, files not counted.
    keptBytes(lane: string): number {
        return this.#keptBytes.get(lane) ?? 0;
    }

    // Returns the message's number.
    send(message: unknown, options: SendOptions): number {
        const content = encodeMessage(message);
        return this.#add(content, content.length, options);
    }

    sendFile(file: FileSource, options: SendOptions): number {
        return this.#add(file, file.size, options);
    }

    #add(content: Outgoing['content'], size: number, { lane, confirmed }: SendOptions): number {
        const number = ++this.#last;
        if (this.#closed) return number;
        const outgoing: Outgoing = { number, lane, size, content, sent: 0, confirmed };
        this.#kept.set(number, outgoing);
        this.#countKept(outgoing, 1);
        this.#queue(outgoing);
        void this.#pump();
        return number;
    }

    #countKept({ content, lane, size }: Outgoing, sign: 1 | -1) {
        if (content instanceof Uint8Array) this.#keptBytes.set(lane, this.keptBytes(lane) + sign * size);
    }

    #queue(outgoing: Outgoing) {
        outgoing.sent = 0;
        if (outgoing.content instanceof Uint8Array) this.#queuedBytes += outgoing.size;
        const lane = this.#lanes.get(outgoing.lane);
        if (lane) lane.push(outgoing);
        else this.#lanes.set(outgoing.lane, [outgoing]);
    }

    get #hasRoom(): boolean {
        return this.#closed || (this.#carrier !== null && this.#queuedBytes <= ROOM_BYTES);
    }

    // Resolves once there is a carrier and at most ROOM_BYTES wait for it, or the link is closed.
    async room(): Promise<void> {
        while (!this.#hasRoom) await new Promise<void>((resolve) => this.#waiting.push(resolve));
    }

    #tellRoom() {
        if (this.#hasRoom) for (const waiting of this.#waiting.splice(0)) waiting();
    }

    // `got`: what the other end has of what this one sent.
    attach(carrier: Carrier, got: Got) {
        this.detach();
        this.#sentBytes = this.#arrivedBytes = 0;
        this.#gotBytes = this.#confirmedBytes = 0;
        this.#limit = START_UNDERWAY;
        this.#marks = [];
        this.#trip = Infinity;
        this.#speed = 0;
        this.#confirm(got);
        this.#lanes.clear();
        this.#queuedBytes = 0;
        for (const outgoing of this.#kept.values()) this.#queue(outgoing);
        this.heardAt = this.spokeAt = performance.now();
        this.#carrier = carrier;
        this.#tellRoom();
        void this.#pump();
    }

    detach() {
        this.#carrier = null;
        this.#messages.clear();
        for (const sink of this.#files.values()) sink.drop();
        this.#files.clear();
        if (this.#receiptTimer !== null) clearTimeout(this.#receiptTimer);
        this.#receiptTimer = null;
    }

    close() {
        this.detach();
        this.#closed = true;
        this.#kept.clear();
        this.#lanes.clear();
        this.#keptBytes.clear();
        this.#queuedBytes = 0;
        this.#tellRoom();
    }

    ping() {
        this.#write(pingFrame());
    }

    #write(frame: string | Uint8Array) {
        if (!this.#carrier) return;
        this.spokeAt = performance.now();
        this.#carrier.send(frame);
    }

    // The first message of the lane whose turn it is. Maps iterate in insertion order: a lane served goes to the end.
    #next(): Outgoing | null {
        for (const [name, lane] of this.#lanes) {
            this.#lanes.delete(name);
            if (!lane[0]) continue;
            this.#lanes.set(name, lane);
            return lane[0];
        }
        return null;
    }

    async #pump() {
        if (this.#pumping) return;
        this.#pumping = true;
        try {
            while (this.#carrier && this.#sentBytes - this.#arrivedBytes < this.#limit) {
                const outgoing = this.#next();
                if (!outgoing) return;
                const { number, size, content } = outgoing;
                const end = Math.min(outgoing.sent + PIECE_BYTES, size);
                let last = end === size;
                let frame: string | Uint8Array;
                if (content instanceof Uint8Array) {
                    frame =
                        size <= PIECE_BYTES
                            ? messageFrame(number, content)
                            : pieceFrame(number, { last }, content.subarray(outgoing.sent, end));
                    this.#queuedBytes -= end - outgoing.sent;
                } else {
                    const carrier = this.#carrier;
                    const bytes = await content.read(outgoing.sent, end).catch(() => null);
                    if (this.#carrier !== carrier) continue;
                    last ||= bytes === null;
                    const flags = { last, file: true, unreadable: bytes === null };
                    frame = pieceFrame(number, flags, bytes ?? new Uint8Array());
                }
                outgoing.sent = end;
                if (last) this.#lanes.get(outgoing.lane)?.shift();
                this.#sentBytes += frame.length;
                this.#marks.push({ sent: this.#sentBytes, arrived: this.#arrivedBytes, time: performance.now() });
                this.#write(frame);
                this.#tellRoom();
            }
        } finally {
            this.#pumping = false;
        }
    }

    #confirm(got: Got) {
        const more = new Set(got.more);
        for (const [number, outgoing] of this.#kept) {
            if (number > got.to && !more.has(number)) continue;
            this.#kept.delete(number);
            this.#countKept(outgoing, -1);
            outgoing.confirmed?.();
        }
    }

    #receipt(bytes: number, got: Got) {
        this.#confirm(got);
        const gained = bytes - this.#arrivedBytes;
        if (gained > 0 && bytes <= this.#sentBytes) {
            const now = performance.now();
            let mark: { sent: number; arrived: number; time: number } | undefined;
            while (this.#marks[0] && this.#marks[0].sent <= bytes) mark = this.#marks.shift();
            this.#arrivedBytes = bytes;
            // A receipt for less may have been held back, which says nothing about the line.
            if (mark && gained >= RECEIPT_AFTER_BYTES) {
                const took = Math.max(1, now - mark.time);
                if (took < this.#trip || now - this.#tripAt > TRIP_KEPT_MS) {
                    this.#trip = took;
                    this.#tripAt = now;
                }
                this.#speed = Math.max(this.#speed * 0.9, (bytes - mark.arrived) / took);
                this.#limit = Math.min(MAX_UNDERWAY, Math.max(MIN_UNDERWAY, 2 * this.#speed * this.#trip));
            }
        }
        void this.#pump();
    }

    // Takes a frame from the carrier. Throws if it isn't valid; the carrier must then be closed.
    take(data: string | Uint8Array) {
        this.heardAt = performance.now();
        const frame = readFrame(data);
        if (frame.kind === 'hello') throw new Error('a second hello');
        if (frame.kind === 'receipt') {
            this.#receipt(frame.bytes, frame.got);
            return;
        }
        if (frame.kind === 'ping') {
            this.#sendReceipt();
            return;
        }
        this.#gotBytes += data.length;
        if (frame.kind === 'message') this.#deliver(frame.number, frame.value);
        else if (frame.file) this.#filePiece(frame);
        else this.#messagePiece(frame);
        if (this.#gotBytes - this.#confirmedBytes >= RECEIPT_AFTER_BYTES) this.#sendReceipt();
        else if (this.#carrier) this.#receiptTimer ??= setTimeout(this.#sendReceipt, RECEIPT_AFTER_MS);
    }

    readonly #sendReceipt = () => {
        if (this.#receiptTimer !== null) clearTimeout(this.#receiptTimer);
        this.#receiptTimer = null;
        this.#confirmedBytes = this.#gotBytes;
        this.#write(receiptFrame(this.#gotBytes, this.got));
    };

    #has(number: number): boolean {
        return number <= this.#gotTo || this.#gotMore.has(number);
    }

    #note(number: number) {
        this.#gotMore.add(number);
        while (this.#gotMore.delete(this.#gotTo + 1)) this.#gotTo++;
    }

    #deliver(number: number, message: unknown) {
        if (this.#has(number)) return;
        this.#note(number);
        this.#options.receive(message);
    }

    #filePiece({ number, last, unreadable, bytes }: Piece) {
        if (this.#has(number)) return;
        let sink = this.#files.get(number);
        if (!sink) {
            if (!this.#options.file) throw new Error('unexpected file');
            sink = this.#options.file(number);
            this.#files.set(number, sink);
        }
        sink.write(bytes);
        if (!last) return;
        this.#files.delete(number);
        this.#note(number);
        if (unreadable) sink.fail();
        else sink.end();
    }

    #messagePiece({ number, last, bytes }: Piece) {
        if (this.#has(number)) return;
        const arriving = this.#messages.get(number) ?? { size: 0, parts: [] };
        this.#messages.set(number, arriving);
        arriving.size += bytes.length;
        if (arriving.size > (this.#options.maxMessageBytes ?? Infinity)) throw new Error('message too large');
        // The carrier may reuse its buffer.
        arriving.parts.push(bytes.slice());
        if (!last) return;
        this.#messages.delete(number);
        const whole = new Uint8Array(arriving.size);
        let at = 0;
        for (const part of arriving.parts) {
            whole.set(part, at);
            at += part.length;
        }
        this.#deliver(number, decodeMessage(whole));
    }
}
