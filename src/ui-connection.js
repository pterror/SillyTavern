import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import express from 'express';
import { WebSocketServer } from 'ws';
import { createConnections } from '@st/server-ui/connection';
import { PIECE_BYTES } from '@st/protocol/wire';
import { outsideReadings } from '../engine/reads.js';
import { PRESENCE_PING_INTERVAL_MS, touchBrowserPresence } from './browser-presence.js';
import { startNotices } from './change-notices.js';
import { UPLOADS_DIRECTORY } from './constants.js';
import { claimTabSession } from './session-presence.js';
import { tabs, ui, uiUser } from './ui-wiring.js';
import { endRequestReading, userStore } from './user-stores.js';
import { loginHolds } from './users.js';
import { getConfigValue } from './util.js';

/** Frames hold at most one piece, plus the text around it. */
const MAX_FRAME_BYTES = 4 * PIECE_BYTES;
/** A lost page's end of a socket doesn't answer the close. */
const CLOSE_WITHIN_MS = 2000;

const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME_BYTES,
    // Both directions keep one context for the whole connection, so repeated content costs next to nothing.
    perMessageDeflate: !!getConfigValue('performance.connectionCompression', true, 'boolean'),
});

/** @type {WeakMap<object, { socket: import('node:net').Socket, head: Buffer, response: http.ServerResponse, taken: boolean }>} */
const upgrades = new WeakMap();

/**
 * Handles a server's `upgrade` event: the request goes through `app` like any other, so every check applies to it, and
 * the connection's route takes the socket. Any other route answers it as a normal request.
 * @param {import('express').Express} app
 * @returns {(request: http.IncomingMessage, socket: any, head: Buffer) => void}
 */
export const upgradeThrough = app => (request, socket, head) => {
    const response = new http.ServerResponse(request);
    response.shouldKeepAlive = false;
    response.assignSocket(socket);
    const upgrade = { socket, head, response, taken: false };
    upgrades.set(request, upgrade);
    socket.on('error', () => socket.destroy());
    response.once('finish', () => {
        if (!upgrade.taken) socket.end();
    });
    app(/** @type {any} */ (request), /** @type {any} */ (response));
};

/**
 * @param {string} origin
 * @param {import('express').Request} request
 * @returns {boolean} whether a page of `origin` is this server's own. A page can't set either header.
 */
function isOwnOrigin(origin, request) {
    if (!URL.canParse(origin)) return false;
    const { host } = new URL(origin);
    return host === request.headers.host || host === request.headers['x-forwarded-host'];
}

/**
 * @param {string} a
 * @param {string} b
 */
const sameText = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * @param {import('express').Request} request
 * @returns {import('@st/server-ui/connection').Visitor}
 */
function visitorOf(request) {
    const { csrfToken, handle, version } = request.session ?? {};
    const csrfOff = globalThis.COMMAND_LINE_ARGS?.disableCsrf === true;
    return {
        user: uiUser(request),
        csrf: token => csrfOff || (typeof csrfToken === 'string' && sameText(token, csrfToken)),
        allowed: () => loginHolds({ handle, version }),
    };
}

/** @type {import('@st/server-ui/connection').ConnectionsOptions['open']} */
async function openWindow({ user }, { session: home, tab, device }, page) {
    const { directories, handle } = user;
    const claim = await claimTabSession({ root: directories.root, session: home, token: tab });
    if (claim.held) return null;
    /** @type {(() => void)[]} */
    const undo = [claim.release];
    const close = () => {
        for (const each of undo.splice(0).reverse()) each();
    };
    try {
        const store = await userStore(directories, handle);
        const notices = await startNotices({ store, directories, home, send: page.notice });
        undo.push(notices.close);
        const connection = ui.connect(user, home, device, page);
        undo.push(connection.close);
        const { events } = store;
        events.once('close', page.end);
        undo.push(() => events.off('close', page.end));

        /** @type {Map<string, { actsFor: string | null, detach: () => void }>} by session */
        const attached = new Map();
        let closed = false;
        let syncing = Promise.resolve();
        // Attaches every session the window's tabs show, with the session it acts for.
        const sync = () => syncing = syncing.then(async () => {
            const { all, chat } = await tabs.sessionsOf(user, home);
            if (closed) return;
            for (const [session, { detach }] of attached) {
                if (all.some(each => each.session === session)) continue;
                detach();
                attached.delete(session);
            }
            for (const { session, actsFor } of all) {
                if (attached.get(session)?.actsFor === actsFor) continue;
                attached.set(session, { actsFor, detach: connection.attach(session, actsFor) });
            }
            notices.follow(chat ?? home);
        }).catch(error => console.error('[ui-connection] failed to attach the window\'s sessions:', error));
        undo.push(tabs.watch(user, home, () => void sync()), () => closed = true);
        await sync();
        return { connection, close };
    } catch (error) {
        close();
        throw error;
    }
}

/** @type {import('@st/server-ui/connection').Connections | null} */
let connections = null;

function allConnections() {
    if (connections) return connections;
    const uploads = path.join(globalThis.DATA_ROOT, UPLOADS_DIRECTORY);
    fs.mkdirSync(uploads, { recursive: true });
    const made = connections = createConnections({ open: openWindow, uploads });
    setInterval(() => {
        if (made.count() > 0) touchBrowserPresence();
    }, PRESENCE_PING_INTERVAL_MS).unref();
    return made;
}

/**
 * Closes the connections opened with a login that ended.
 * @param {string} csrfToken
 */
export const closeLogin = csrfToken => connections?.closeLogin(csrfToken);

/**
 * @param {import('ws').WebSocket} ws
 * @param {import('@st/server-ui/connection').Visitor} visitor
 */
function serve(ws, visitor) {
    touchBrowserPresence();
    const page = allConnections().accept(visitor, {
        send: frame => ws.send(frame),
        close(code) {
            ws.close(code);
            setTimeout(() => ws.terminate(), CLOSE_WITHIN_MS).unref();
        },
    });
    ws.on('message', (data, isBinary) => outsideReadings(() => page.receive(isBinary ? /** @type {Buffer} */ (data) : String(data))));
    ws.on('close', code => outsideReadings(() => page.closed(code)));
    ws.on('error', error => console.warn('[ui-connection] socket error:', error.message));
}

export const connectionRouter = express.Router();
connectionRouter.get('/', (request, response) => {
    const upgrade = upgrades.get(request);
    if (!upgrade || request.headers.upgrade?.toLowerCase() !== 'websocket') {
        // The page asks here why its connection isn't accepted.
        const { origin } = request.query;
        return response.status(426).send(typeof origin === 'string' ? { origin: isOwnOrigin(origin, request) } : {});
    }
    // Only browsers send it, and always; a program that isn't one can't use a person's login.
    const { origin } = request.headers;
    if (origin !== undefined && !isOwnOrigin(origin, request)) return response.sendStatus(403);
    endRequestReading(request);
    upgrade.taken = true;
    upgrade.response.detachSocket(upgrade.socket);
    const visitor = visitorOf(request);
    outsideReadings(() => sockets.handleUpgrade(request, upgrade.socket, upgrade.head, ws => serve(ws, visitor)));
});
