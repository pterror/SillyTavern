import { newSessionKey } from './chat-engine.js';
import { requestStore } from './user-stores.js';
import { useTab } from './tab-use.js';

export const SESSION_HEADER = 'X-ST-Session';
/** Sent ('1') by a request the tab makes on its user's behalf, rather than on its own (`public/scripts/user-acting.js`). */
export const TAB_USE_HEADER = 'X-ST-Tab-Use';
export const SESSION_MOVED_HEADER = 'X-ST-Session-Moved';
export const SESSION_DELETED_HEADER = 'X-ST-Session-Deleted';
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
 * Makes the tab of a request it sends on its user's behalf the one used last (`useTab`).
 * @param {import('express').Request} req
 * @param {import('express').Response} _res
 * @param {import('express').NextFunction} next
 */
export async function noteTabUse(req, _res, next) {
    const session = sessionHeaderOf(req);
    if (req.get(TAB_USE_HEADER) === '1' && session !== undefined && UUID.test(session) && req.user) {
        try {
            useTab((await requestStore(req)).lib, session);
        } catch (err) {
            console.error('Noting the tab\'s use failed:', err);
        }
    }
    next();
}

export class RequestSession {
    /**
     * @param {string} header
     * @param {string} user
     * @param {{ session: string | null, identifier: string, deleted?: true }} resolved
     */
    constructor(header, user, resolved) {
        this.header = header;
        this.user = user;
        this.resolved = resolved;
        /** @type {string | null} */
        this.made = null;
    }

    get identifier() {
        return this.made ?? this.resolved.identifier;
    }

    /**
     * @returns {import('./chat-engine.js').Actor}
     */
    actor() {
        const session = this.resolved.session ?? (this.made ??= newSessionKey());
        return { user: this.user, session };
    }

    /**
     * @returns {import('./chat-engine.js').Actor}
     */
    reader() {
        return { user: this.user, session: this.resolved.session ?? this.made };
    }

    /**
     * @param {{ setHeader(name: string, value: string): unknown }} res
     * @param {{ moved?: boolean }} [o]
     */
    setHeaders(res, { moved = false } = {}) {
        if (this.resolved.deleted) res.setHeader(SESSION_DELETED_HEADER, '1');
        const session = this.made ?? (moved ? this.resolved.session : null);
        if (session) res.setHeader(SESSION_MOVED_HEADER, session);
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
