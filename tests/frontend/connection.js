import { CLOSE_RETURNING, decodeMessage, readFrame } from '../../packages/protocol/src/wire.ts';

export const CONNECTION = '/api/ui/connection';
const isConnection = (/** @type {string | URL} */ url) => new URL(url).pathname === CONNECTION;

/** @typedef {{ id: string, session: string, type: string, payload: any }} Action */

/**
 * @typedef {object} Log what went over a page's connections, oldest first
 * @property {Action[]} actions each time one was sent
 * @property {{ action: Action, answer: any }[]} answers
 * @property {any[]} hellos
 * @property {any[]} welcomes
 * @property {Set<(push: any) => void>} onPush gets each view push
 * @property {(() => void)[]} waiting called on every new entry
 */

/** @type {WeakMap<import('@playwright/test').Page, Log>} */
const logs = new WeakMap();

/**
 * Reads the messages of one direction of one socket.
 * @param {(hello: any) => void} onHello
 * @param {(message: any) => void} onMessage
 */
function reader(onHello, onMessage) {
    /** @type {Map<number, Uint8Array[]>} */
    const pieces = new Map();
    return (/** @type {string | Buffer} */ data) => {
        const frame = readFrame(data);
        if (frame.kind === 'hello') onHello(frame.value);
        if (frame.kind === 'message') onMessage(frame.value);
        if (frame.kind !== 'piece' || frame.file) return;
        const parts = [...(pieces.get(frame.number) ?? []), frame.bytes];
        pieces.set(frame.number, parts);
        if (frame.last) onMessage(decodeMessage(Buffer.concat(parts)));
    };
}

/** @param {import('@playwright/test').Page} page before it loads */
export function followConnection(page) {
    /** @type {Log} */
    const log = { actions: [], answers: [], hellos: [], welcomes: [], onPush: new Set(), waiting: [] };
    logs.set(page, log);
    const add = (/** @type {any[]} */ to, /** @type {any} */ entry) => {
        to.push(entry);
        for (const look of [...log.waiting]) look();
    };
    page.on('websocket', socket => {
        if (!isConnection(socket.url())) return;
        const sent = reader(hello => add(log.hellos, hello), action => add(log.actions, action));
        const received = reader(welcome => add(log.welcomes, welcome), message => {
            if (message?.type === 'views') for (const each of log.onPush) each(message);
            if (message?.type !== 'answer') return;
            const action = log.actions.find(each => each.id === message.id);
            if (action) add(log.answers, { action, answer: message.answer });
        });
        socket.on('framesent', ({ payload }) => sent(payload));
        socket.on('framereceived', ({ payload }) => received(payload));
    });
}

/** @param {import('@playwright/test').Page} page */
export const connectionLog = page => /** @type {Log} */ (logs.get(page));

/**
 * @template T
 * @param {import('@playwright/test').Page} page
 * @param {(log: Log) => T[]} of
 * @param {(entry: T) => boolean} which
 * @param {number} [timeout] ms
 * @returns {Promise<T>} the next such entry
 */
export function nextOf(page, of, which, timeout = 15000) {
    const log = connectionLog(page);
    const from = of(log).length;
    return new Promise((resolve, reject) => {
        const end = () => {
            clearTimeout(timer);
            log.waiting.splice(log.waiting.indexOf(look), 1);
        };
        const look = () => {
            const found = of(log).slice(from).find(which);
            if (found === undefined) return;
            end();
            resolve(found);
        };
        const timer = setTimeout(() => {
            end();
            reject(new Error(`nothing came over the connection within ${timeout} ms`));
        }, timeout);
        log.waiting.push(look);
    });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} type
 * @param {(payload: any) => boolean} [which]
 */
export const actionSent = (page, type, which = () => true) =>
    nextOf(page, log => log.actions, action => action.type === type && which(action.payload));

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} type
 * @param {(payload: any) => boolean} [which]
 * @returns {Promise<any>} the answer
 */
export const actionAnswered = async (page, type, which = () => true) =>
    (await nextOf(page, log => log.answers, ({ action }) => action.type === type && which(action.payload))).answer;

/**
 * Stands between the pages of `where` and the server. Applies to pages loaded from now on.
 * @param {import('@playwright/test').Page | import('@playwright/test').BrowserContext} where
 */
export async function betweenConnection(where) {
    /** @type {Set<{ page: import('@playwright/test').WebSocketRoute, server: import('@playwright/test').WebSocketRoute }>} */
    const open = new Set();
    const held = { on: false, waiting: /** @type {(() => void)[]} */ ([]) };
    const between = {
        /**
         * Runs before an action goes on to the server, without holding up later ones; may return another to send.
         * @type {(action: Action) => Promise<Action | void> | Action | void}
         */
        onAction: () => {},
        /**
         * Runs before an answer goes on to the page; false drops it.
         * @type {(id: string, answer: any) => boolean}
         */
        onAnswer: () => true,
        /** @type {any[]} */
        hellos: [],
        /** Whether connections are refused. */
        down: false,
        /** @type {number[]} when the page asked for a connection */
        attempts: [],
        /** Keeps what the server sends from the pages, until let go in the same order. */
        hold(on = true) {
            held.on = on;
            if (!on) for (const pass of held.waiting.splice(0)) pass();
        },
        /** Loses the open connections. `forget`: the server doesn't keep the windows. */
        cut({ forget = false } = {}) {
            for (const each of open) {
                open.delete(each);
                void each.server.close({ code: forget ? 1000 : CLOSE_RETURNING });
                void each.page.close({ code: CLOSE_RETURNING });
            }
        },
    };
    await where.routeWebSocket(isConnection, page => {
        between.attempts.push(Date.now());
        if (between.down) {
            void page.close({ code: CLOSE_RETURNING });
            return;
        }
        const server = page.connectToServer();
        const pair = { page, server };
        open.add(pair);
        page.onMessage(data => {
            const frame = readFrame(data);
            if (frame.kind === 'hello') between.hellos.push(frame.value);
            if (frame.kind !== 'message') return server.send(data);
            const changed = between.onAction(/** @type {Action} */ (frame.value));
            if (changed === undefined) return server.send(data);
            void Promise.resolve(changed).then(action => {
                if (open.has(pair)) server.send(action ? `m${frame.number} ${JSON.stringify(action)}` : data);
            });
        });
        server.onMessage(data => {
            const frame = readFrame(data);
            const message = frame.kind === 'message' ? /** @type {any} */ (frame.value) : null;
            if (message?.type === 'answer' && !between.onAnswer(message.id, message.answer)) return;
            if (held.on) held.waiting.push(() => page.send(data));
            else page.send(data);
        });
    });
    return between;
}
