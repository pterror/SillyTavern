/**
 * The Express request and response of a turn no page has to wait for: the backends' handlers answer it as they would a
 * page, and any number of pages can read the answer, from its start, while it comes and after.
 */
import { EventEmitter } from 'node:events';
import { Writable } from 'node:stream';

/**
 * @param {{ get(name: string): string | undefined, user: any, session?: any }} by whose page asked
 * @param {Record<string, any>} body
 * @param {Record<string, string | undefined>} [headers] in place of the page's, by lowercase name
 * @returns {import('express').Request}
 */
export function turnRequest(by, body, headers = {}) {
    const get = (/** @type {string} */ name) => (Object.hasOwn(headers, name.toLowerCase()) ? headers[name.toLowerCase()] : by.get(name));
    return /** @type {any} */ ({ user: by.user, session: by.session, body, get, header: get, headers: {}, params: {}, query: {}, method: 'POST', socket: new EventEmitter() });
}

export class TurnResponse extends Writable {
    /** @param {import('express').Request} request */
    constructor(request) {
        super({ highWaterMark: Number.MAX_SAFE_INTEGER });
        this.req = request;
        this.socket = request.socket;
        /** @type {Record<string, any>} */
        this.locals = {};
        this.statusCode = 200;
        this.statusMessage = '';
        this.headersSent = false;
        /** Whether the answer is an error, whatever its status. */
        this.failed = false;
        /** Whether a page was reading when the answer ended. */
        this.readToEnd = false;
        /** @type {Record<string, string>} by lowercase name */
        this.sentHeaders = {};
        /** @type {Buffer[]} */
        this.chunks = [];
        this.readers = 0;
    }

    /**
     * @param {Buffer} chunk
     * @param {string} _encoding
     * @param {() => void} done
     */
    _write(chunk, _encoding, done) {
        this.#open();
        this.chunks.push(chunk);
        this.emit('chunk', chunk);
        done();
    }

    /** @param {() => void} done */
    _final(done) {
        this.#open();
        this.readToEnd = this.readers > 0;
        done();
    }

    #open() {
        if (!this.headersSent) this.writeHead(this.statusCode);
    }

    /** @param {number} statusCode */
    writeHead(statusCode) {
        this.statusCode = statusCode;
        if (this.headersSent) return this;
        this.headersSent = true;
        this.failed ||= statusCode >= 400;
        this.emit('head');
        return this;
    }

    /** @param {number} code */
    status(code) {
        this.statusCode = code;
        return this;
    }

    /**
     * @param {string} name
     * @param {string | number} value
     */
    setHeader(name, value) {
        this.sentHeaders[name.toLowerCase()] = String(value);
        return this;
    }

    /** @param {string} name */
    getHeader(name) {
        return this.sentHeaders[name.toLowerCase()];
    }

    /** @param {unknown} body */
    json(body) {
        this.failed ||= Boolean(/** @type {any} */ (body)?.error);
        this.setHeader('Content-Type', 'application/json; charset=utf-8');
        this.end(JSON.stringify(body));
        return this;
    }

    /** @param {unknown} body */
    send(body) {
        if (body !== null && typeof body === 'object' && !Buffer.isBuffer(body)) return this.json(body);
        if (typeof body === 'string' && this.getHeader('Content-Type') === undefined) this.setHeader('Content-Type', 'text/html; charset=utf-8');
        this.end(body);
        return this;
    }

    /** @param {number} code */
    sendStatus(code) {
        return this.status(code).send(String(code));
    }

    /**
     * Answers `response` as this one is answered. `left` is emitted when the last page reading leaves before the end.
     * @param {import('express').Response} response
     */
    answer(response) {
        this.readers++;
        const write = (/** @type {Buffer} */ chunk) => void response.write(chunk);
        const finish = () => void response.end();
        const head = () => {
            response.status(this.statusCode);
            for (const [name, value] of Object.entries(this.sentHeaders)) response.setHeader(name, value);
            for (const chunk of this.chunks) response.write(chunk);
            if (this.writableFinished) return finish();
            this.on('chunk', write);
            this.once('finish', finish);
        };
        response.once('close', () => {
            this.off('head', head);
            this.off('chunk', write);
            this.off('finish', finish);
            this.readers--;
            if (this.readers === 0 && !this.writableFinished) this.emit('left');
        });
        if (this.headersSent) head();
        else this.once('head', head);
    }
}
