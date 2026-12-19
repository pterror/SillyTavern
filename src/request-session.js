export const SESSION_HEADER = 'X-ST-Session';
export const DEVICE_HEADER = 'X-ST-Device';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * @param {unknown} value
 * @returns {string | null} `value` if it is a valid device id
 */
export function deviceIdOf(value) {
    return typeof value === 'string' && UUID.test(value) ? value : null;
}

/**
 * @param {{ get(name: string): string | undefined }} req
 * @returns {string | null} device id header, if present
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
 * @returns {string | null} tab session header, if present
 */
export function tabSessionOf(req) {
    const value = sessionHeaderOf(req);
    return value !== undefined && UUID.test(value) ? value : null;
}

/** Every caller must send X-ST-Session ('none' if it has no session). */
export class SessionHeaderMissing extends Error {
    constructor() {
        super(`missing ${SESSION_HEADER} header`);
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
 * A write needs the tab's session, which the page owns; the server never creates one. Thrown when the request has
 * none or it was deleted.
 */
export class NoSession extends Error {
    constructor() {
        super('no session for write');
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
