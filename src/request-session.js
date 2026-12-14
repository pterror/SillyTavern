export const SESSION_HEADER = 'X-ST-Session';
export const DEVICE_HEADER = 'X-ST-Device';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * @param {unknown} value
 * @returns {string | null} the value, when it is a device id
 */
export function deviceIdOf(value) {
    return typeof value === 'string' && UUID.test(value) ? value : null;
}

/**
 * @param {{ get(name: string): string | undefined }} req
 * @returns {string | null} the browser's device id, when the request names one
 */
export function deviceHeaderOf(req) {
    return deviceIdOf(req.get(DEVICE_HEADER));
}

/**
 * @param {{ get(name: string): string | undefined }} req
 * @returns {string | undefined}
 */
export function sessionHeaderOf(req) {
    const value = req.get(SESSION_HEADER);
    return value === undefined || value === '' ? undefined : value;
}

/**
 * @param {{ get(name: string): string | undefined }} req
 * @returns {string | null} the tab's session, when the request names one
 */
export function tabSessionOf(req) {
    const value = sessionHeaderOf(req);
    return value !== undefined && UUID.test(value) ? value : null;
}

/** A request that doesn't say which session it is from: every caller sends X-ST-Session ('none' when it has none). */
export class SessionHeaderMissing extends Error {
    constructor() {
        super(`The request has no ${SESSION_HEADER} header`);
        this.status = 400;
    }
}

/**
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
export function requireSessionHeader(req, res, next) {
    if (sessionHeaderOf(req) === undefined) return res.status(400).send({ error: new SessionHeaderMissing().message });
    next();
}

/**
 * A write from a request with no session, or one since deleted: a write acts in the session of the tab it is made in,
 * which the page holds; the server makes none for it.
 */
export class NoSession extends Error {
    constructor() {
        super('The request has no session to act in');
        this.status = 409;
    }
}

export class RequestSession {
    /**
     * @param {string} header
     * @param {string} user
     * @param {{ session: string | null, identifier: string }} resolved
     */
    constructor(header, user, resolved) {
        this.header = header;
        this.user = user;
        this.resolved = resolved;
    }

    get identifier() {
        return this.resolved.identifier;
    }

    /**
     * @returns {import('./chat-engine.js').Actor}
     * @throws {NoSession}
     */
    actor() {
        if (this.resolved.session === null) throw new NoSession();
        return { user: this.user, session: this.resolved.session };
    }

    /**
     * @returns {import('./chat-engine.js').Actor}
     */
    reader() {
        return { user: this.user, session: this.resolved.session };
    }
}

/**
 * @param {import('./chat-engine.js').ChatEngine} chats
 * @param {{ get(name: string): string | undefined, user: { profile: { handle: string } } }} req
 * @param {bigint} tree
 */
export async function requestSession(chats, req, tree) {
    const header = sessionHeaderOf(req);
    if (header === undefined) throw new SessionHeaderMissing();
    const user = req.user.profile.handle;
    return new RequestSession(header, user, await chats.resolveSession({ tree, user, header }));
}
