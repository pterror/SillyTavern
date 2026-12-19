import { STATUS_CODES } from 'node:http';

// Import 'undici/index.js', not bare 'undici': Bun maps the bare name to its built-in module, whose dispatchers are
// no-ops. The package's request() uses the dispatcher `initOutgoingRequests` installs (private request filter, proxy).
import { getGlobalDispatcher, interceptors, request } from 'undici/index.js';

const MAX_REDIRECTIONS = 20;
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

/**
 * @param {HeadersInit | undefined} init
 * @returns {Headers}
 */
function requestHeaders(init) {
    const headers = new Headers(init);
    if (!headers.has('accept-encoding')) headers.set('accept-encoding', 'gzip, deflate, br');
    return headers;
}

/**
 * @param {BodyInit | null | undefined} body
 * @param {Headers} headers
 * @returns {string | Uint8Array | undefined}
 */
function requestBody(body, headers) {
    if (body == null) return undefined;
    if (typeof body === 'string') {
        if (!headers.has('content-type')) headers.set('content-type', 'text/plain;charset=UTF-8');
        return body;
    }
    if (body instanceof URLSearchParams) {
        if (!headers.has('content-type')) headers.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8');
        return body.toString();
    }
    if (body instanceof Uint8Array) return body;
    if (body instanceof ArrayBuffer) return new Uint8Array(body);
    throw new TypeError(`fetchOutgoing(): body must be a string, URLSearchParams or bytes, got ${Object.prototype.toString.call(body)}`);
}

/**
 * @param {Record<string, string | string[] | undefined>} raw
 * @returns {Headers}
 */
function responseHeaders(raw) {
    const headers = new Headers();
    for (const [name, value] of Object.entries(raw)) {
        if (value === undefined) continue;
        for (const each of Array.isArray(value) ? value : [value]) headers.append(name, each);
    }
    return headers;
}

/**
 * fetch()-like wrapper over undici's request() for all outgoing server requests: follows redirects, decompresses, and
 * returns a web Response. Failures (before the response or while reading the body) reject with an Error carrying the
 * cause's `code` (see `outgoingRequestError`). Aborts reject with the signal's reason or an AbortError. Aborting or
 * cancelling the body closes the connection.
 * @param {string | URL} input
 * @param {{ method?: string, headers?: HeadersInit, body?: BodyInit | null, signal?: AbortSignal | null }} [init]
 * @returns {Promise<Response>}
 */
export async function fetchOutgoing(input, init = {}) {
    const url = new URL(input);
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = requestHeaders(init.headers);
    const body = requestBody(init.body, headers);
    const dispatcher = getGlobalDispatcher().compose(
        interceptors.redirect({ maxRedirections: MAX_REDIRECTIONS }),
        interceptors.decompress({ skipErrorResponses: false }),
    );
    let reply;
    try {
        reply = await request(url, {
            method: /** @type {any} */ (method),
            headers: Object.fromEntries(headers),
            body,
            signal: init.signal ?? undefined,
            dispatcher,
        });
    } catch (error) {
        throw outgoingRequestError(error, false);
    }
    const status = reply.statusCode;
    const options = { status, statusText: STATUS_CODES[status] ?? '', headers: responseHeaders(/** @type {any} */ (reply.headers)) };
    if (method === 'HEAD' || NULL_BODY_STATUSES.has(status)) {
        reply.body.destroy();
        return new Response(null, options);
    }
    const chunks = reply.body[Symbol.asyncIterator]();
    const stream = new ReadableStream({
        async pull(controller) {
            try {
                const { done, value } = await chunks.next();
                if (done) controller.close();
                else controller.enqueue(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
            } catch (error) {
                controller.error(outgoingRequestError(error, true));
            }
        },
        cancel(reason) {
            reply.body.destroy(reason instanceof Error ? reason : undefined);
        },
    });
    return new Response(stream, options);
}

/**
 * @param {unknown} error rejection from undici's request() or its body
 * @param {boolean} midReply whether the response had started
 * @returns {unknown} Error with the cause's `code` and the original as `cause`; aborts are returned unchanged
 */
export function outgoingRequestError(error, midReply) {
    if (!(error instanceof Error) || error.name === 'AbortError') return error;
    const cause = /** @type {Error & { code?: string, errors?: Error[] }} */ (error);
    const reason = cause.message || (cause.errors ?? []).map(inner => inner.message).filter(Boolean).join('; ') || cause.code || cause.name;
    const message = midReply
        ? `The connection closed before the reply ended: ${reason}`
        : cause.code === 'ECONNREFUSED' ? `Connection refused: ${reason}` : reason;
    return Object.assign(new Error(message, { cause: error }), cause.code ? { code: cause.code } : {});
}
