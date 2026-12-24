/** The encoding of requests and answers; `src/ffi/wire.rs` describes it. */

const NULL = 0;
const UNDEFINED = 1;
const FALSE = 2;
const TRUE = 3;
const NUMBER = 4;
const BIGINT = 5;
const BIGINT_OUT_OF_RANGE = 6;
const ASCII = 7;
const TEXT = 8;
const BYTES = 9;
const LIST = 10;
const BIGINTS = 11;
const RECORD = 12;

const REQUEST_HEAD = 24;
export const ANSWER_HEAD = 16;

/** Status of an answer. */
export const DONE = 0;
export const REJECTED = 1;
export const FAILED = 2;
export const NOTICE = 3;
export const REFUSED = 4;

/** A larger request's buffer isn't kept for the next. */
const KEPT = 1 << 20;

const inRange = (/** @type {bigint} */ n) => n >= 0n && n <= 0xffffffffffffffffn;

/** Writes requests, one at a time, into a buffer it reuses. */
export class RequestWriter {
    #buffer = Buffer.allocUnsafeSlow(64 << 10);
    #view = new DataView(this.#buffer.buffer);
    #at = 0;
    /** @type {Map<string, number>} */
    #names = new Map();

    /**
     * The request's bytes, valid until the next `write`. Text is written as UTF-8, so a lone surrogate becomes U+FFFD.
     * @param {number} ticket
     * @param {number} snapshot
     * @param {number} store
     * @param {number} flags
     * @param {string} operation
     * @param {unknown[]} args
     * @returns {Buffer}
     */
    write(ticket, snapshot, store, flags, operation, args) {
        this.#at = REQUEST_HEAD;
        this.#names.clear();
        this.#view.setFloat64(0, ticket, true);
        this.#view.setFloat64(8, snapshot, true);
        this.#view.setUint32(16, store, true);
        this.#view.setUint32(20, flags, true);
        this.#value(operation);
        for (const arg of args) this.#value(arg);
        const request = this.#buffer.subarray(0, this.#at);
        if (this.#buffer.length > KEPT) this.#allocate(64 << 10);
        return request;
    }

    /**
     * @param {number} size
     */
    #allocate(size) {
        this.#buffer = Buffer.allocUnsafeSlow(size);
        this.#view = new DataView(this.#buffer.buffer);
    }

    /**
     * Makes room for `more` bytes.
     * @param {number} more
     */
    #room(more) {
        if (this.#at + more <= this.#buffer.length) return;
        const old = this.#buffer.subarray(0, this.#at);
        this.#allocate(Math.max(this.#buffer.length * 2, this.#at + more));
        old.copy(this.#buffer);
    }

    /**
     * @param {number} tag
     * @param {number} length
     */
    #sized(tag, length) {
        this.#buffer[this.#at] = tag;
        this.#view.setUint32(this.#at + 1, length, true);
        this.#at += 5;
    }

    /**
     * @param {string} text
     */
    #text(text) {
        const most = text.length * 3;
        this.#room(5 + most);
        const length = this.#buffer.write(text, this.#at + 5, most, 'utf8');
        this.#sized(TEXT, length);
        this.#at += length;
    }

    /**
     * @param {string} name
     */
    #name(name) {
        const known = this.#names.get(name);
        this.#room(4 + name.length * 3);
        if (known !== undefined) {
            this.#view.setUint16(this.#at, known, true);
            this.#at += 2;
            return;
        }
        const number = this.#names.size;
        if (number > 0xffff || name.length > 0x5555) throw new RangeError('The request has too many property names, or one too long.');
        this.#names.set(name, number);
        const length = this.#buffer.write(name, this.#at + 4, name.length * 3, 'utf8');
        this.#view.setUint16(this.#at, number, true);
        this.#view.setUint16(this.#at + 2, length, true);
        this.#at += 4 + length;
    }

    /**
     * @param {unknown} value
     */
    #value(value) {
        this.#room(9);
        switch (typeof value) {
            case 'undefined':
                this.#buffer[this.#at++] = UNDEFINED;
                return;
            case 'boolean':
                this.#buffer[this.#at++] = value ? TRUE : FALSE;
                return;
            case 'number':
                this.#buffer[this.#at] = NUMBER;
                this.#view.setFloat64(this.#at + 1, value, true);
                this.#at += 9;
                return;
            case 'bigint':
                if (!inRange(value)) {
                    this.#buffer[this.#at++] = BIGINT_OUT_OF_RANGE;
                    return;
                }
                this.#buffer[this.#at] = BIGINT;
                this.#view.setBigUint64(this.#at + 1, value, true);
                this.#at += 9;
                return;
            case 'string':
                this.#text(value);
                return;
            case 'object':
                break;
            default:
                throw new TypeError(`The engine takes no ${typeof value}.`);
        }
        if (value === null) {
            this.#buffer[this.#at++] = NULL;
        } else if (Array.isArray(value)) {
            this.#list(value);
        } else if (value instanceof Uint8Array) {
            this.#room(5 + value.length);
            this.#sized(BYTES, value.length);
            this.#buffer.set(value, this.#at);
            this.#at += value.length;
        } else {
            const names = Object.keys(value);
            this.#sized(RECORD, names.length);
            for (const name of names) {
                this.#name(name);
                this.#value(/** @type {any} */ (value)[name]);
            }
        }
    }

    /**
     * @param {unknown[]} list
     */
    #list(list) {
        const n = list.length;
        if (n === 0 || !list.every(v => typeof v === 'bigint' && inRange(v))) {
            this.#sized(LIST, n);
            for (let i = 0; i < n; i++) this.#value(list[i]);
            return;
        }
        this.#room(5 + n * 8);
        this.#sized(BIGINTS, n);
        for (let i = 0; i < n; i++, this.#at += 8) this.#view.setBigUint64(this.#at, /** @type {bigint} */ (list[i]), true);
    }
}

/**
 * Reads the answer at `at`. What it returns keeps nothing of `buffer`, which may be reused.
 */
export class AnswerReader {
    #buffer;
    #view;
    #at = 0;
    /** @type {string[]} */
    #names = [];

    /**
     * @param {Buffer} buffer
     */
    constructor(buffer) {
        this.#buffer = buffer;
        this.#view = new DataView(buffer.buffer, buffer.byteOffset, buffer.length);
    }

    /**
     * @param {number} at
     */
    ticket(at) {
        return this.#view.getFloat64(at, true);
    }

    /**
     * Bytes the whole answer takes.
     * @param {number} at
     */
    size(at) {
        return ANSWER_HEAD + this.#view.getUint32(at + 8, true);
    }

    /**
     * @param {number} at
     */
    status(at) {
        return this.#view.getUint32(at + 12, true);
    }

    /**
     * @param {number} at
     * @returns {any}
     */
    value(at) {
        this.#at = at + ANSWER_HEAD;
        this.#names.length = 0;
        return this.#value();
    }

    #length() {
        const length = this.#view.getUint32(this.#at, true);
        this.#at += 4;
        return length;
    }

    #name() {
        const number = this.#view.getUint16(this.#at, true);
        this.#at += 2;
        if (number === this.#names.length) {
            const start = this.#at + 2;
            this.#at = start + this.#view.getUint16(this.#at, true);
            this.#names.push(this.#buffer.toString('latin1', start, this.#at));
        }
        return this.#names[number];
    }

    /**
     * @returns {any}
     */
    #value() {
        const tag = this.#buffer[this.#at++];
        switch (tag) {
            case NULL: return null;
            case FALSE: return false;
            case TRUE: return true;
            case NUMBER: {
                const n = this.#view.getFloat64(this.#at, true);
                this.#at += 8;
                return n;
            }
            case BIGINT: {
                const n = this.#view.getBigUint64(this.#at, true);
                this.#at += 8;
                return n;
            }
            case ASCII:
            case TEXT: {
                const end = this.#length() + this.#at;
                const text = tag === ASCII ? this.#buffer.toString('latin1', this.#at, end) : this.#buffer.toString('utf8', this.#at, end);
                this.#at = end;
                return text;
            }
            case BYTES: {
                const end = this.#length() + this.#at;
                const bytes = Buffer.from(this.#buffer.subarray(this.#at, end));
                this.#at = end;
                return bytes;
            }
            case LIST: {
                const n = this.#length();
                const list = new Array(n);
                for (let i = 0; i < n; i++) list[i] = this.#value();
                return list;
            }
            case BIGINTS: {
                const n = this.#length();
                const list = new Array(n);
                for (let i = 0; i < n; i++, this.#at += 8) list[i] = this.#view.getBigUint64(this.#at, true);
                return list;
            }
            case RECORD: {
                /** @type {Record<string, unknown>} */
                const record = {};
                for (let left = this.#length(); left > 0; left--) {
                    const name = this.#name();
                    record[name] = this.#value();
                }
                return record;
            }
            default: throw new Error(`The engine's answer has an unknown value tag ${tag}.`);
        }
    }
}
