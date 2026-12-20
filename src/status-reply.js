/**
 * @typedef {object} StatusReply
 * @property {number} status HTTP status
 * @property {any} body as sent; undefined for `sendStatus` and `end`
 * @property {Record<string, string>} headers
 */

/**
 * Stands in for the Express response a backend status check answers on, so the check runs outside a route. The body is
 * copied when sent: checks go on changing it afterwards for their own use.
 */
export function statusReply() {
    /** @type {StatusReply} */
    const reply = { status: 200, body: undefined, headers: {} };
    let sent = false;
    const recorder = {
        reply,
        get headersSent() {
            return sent;
        },
        /** @param {number} code */
        status(code) {
            reply.status = code;
            return recorder;
        },
        /** @param {unknown} [body] */
        send(body) {
            reply.body = body === undefined ? undefined : structuredClone(body);
            sent = true;
            return recorder;
        },
        /** @param {number} code */
        sendStatus(code) {
            reply.status = code;
            sent = true;
            return recorder;
        },
        /**
         * @param {string} name
         * @param {string} value
         */
        setHeader(name, value) {
            reply.headers[name.toLowerCase()] = value;
        },
        end() {
            sent = true;
        },
    };
    return recorder;
}

/**
 * Answers `response` as `reply` says.
 * @param {import('express').Response} response
 * @param {StatusReply} reply
 */
export function sendReply(response, reply) {
    for (const [name, value] of Object.entries(reply.headers)) response.setHeader(name, value);
    if (reply.body === undefined) return response.sendStatus(reply.status);
    return response.status(reply.status).send(reply.body);
}
