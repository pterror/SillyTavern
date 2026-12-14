import { changeStreamRetryDelayMs } from './change-stream-backoff.js';
import { deviceId } from './device-id.js';

/** The window's home session, which identifies the window to the server (docs/design/tabs.md). */
const TAB_KEY = 'st:tab-session';
const TOKEN_KEY = 'st:tab-token';
const OLD_DEVICE_KEY = 'st:device-session';
/** Where a tab's page kept its place in its session's history, before the server kept the window's tabs. */
const OLD_POSITION_KEY = 'st:tab-position';
// The session this tab's last page held when it went away. The next page of the same tab (a reload, or the tab
// restored) finds it and waits for that page's lock instead of taking the session for another tab's.
const LEFT_KEY = 'st:tab-left';

/** @type {string | null} the window's home session since this page set it; storage keeps it for the tab's next page */
let inMemory = null;
/** @type {string | null} */
let tokenInMemory = null;
/** @type {string | null} the window's chat tab's session as the window's start answered it, until its tabs are read */
let startedChat = null;
/** @type {(() => string | null | undefined) | null} */
let chatSession = null;
let ready = false;
/** How long a page waits for the stream to say whether another tab holds its session before it loads anyway, as its own */
export const STREAM_WAIT_MS = 3000;
/** @type {Promise<void> | null} */
let preparing = null;
/** @type {() => Record<string, string>} */
let requestHeaders = () => ({});

/**
 * @param {Storage | undefined} storage
 * @param {string} key
 */
function read(storage, key) {
    try {
        return storage?.getItem(key) ?? null;
    } catch {
        return null;
    }
}

/**
 * @param {Storage | undefined} storage
 * @param {string} key
 * @param {string | null} value
 */
function write(storage, key, value) {
    try {
        if (value === null) storage?.removeItem(key);
        else storage?.setItem(key, value);
    } catch {
        // Storage unavailable: the tab keeps its session in memory only.
    }
}

/**
 * @returns {string | null} the window's home session
 */
export function tabSession() {
    if (inMemory !== null) return inMemory;
    const stored = read(globalThis.sessionStorage, TAB_KEY);
    return stored === '' ? null : stored;
}

/**
 * @returns {string} the window's home session, which it has once its page has started
 */
export function homeSession() {
    const session = tabSession();
    if (session === null) throw new Error('The window has no session until its page has started');
    return session;
}

export function tabToken() {
    const storedToken = read(globalThis.sessionStorage, TOKEN_KEY) ?? tokenInMemory;
    if (storedToken) return storedToken;
    const b = new Uint8Array(16);
    globalThis.crypto.getRandomValues(b);
    const made = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    tokenInMemory = made;
    write(globalThis.sessionStorage, TOKEN_KEY, made);
    return made;
}

function mintToken() {
    tokenInMemory = null;
    write(globalThis.sessionStorage, TOKEN_KEY, null);
    return tabToken();
}

/** @type {(() => void) | null} */
let releaseLock = null;

/** @param {string} session */
function lockName(session) {
    return `st-session:${session}`;
}

/** @returns {any} */
function locks() {
    return globalThis.navigator?.locks ?? null;
}

/**
 * @param {string} session
 */
async function lockHeld(session) {
    const l = locks();
    if (!l) return false;
    const { held } = await l.query();
    return held.some((/** @type {{ name: string }} */ h) => h.name === lockName(session));
}

/** @param {string | null} session */
function holdLock(session) {
    releaseLock?.();
    releaseLock = null;
    const l = locks();
    if (!l || session === null) return;
    /** @type {() => void} */
    let release = () => {};
    const until = new Promise(resolve => release = () => resolve(undefined));
    l.request(lockName(session), () => until).catch(() => {});
    releaseLock = release;
}

/**
 * @param {string} session
 */
function setSession(session) {
    const before = tabSession();
    inMemory = session;
    write(globalThis.sessionStorage, TAB_KEY, session);
    if (session === before) return;
    holdLock(session);
    if (ready) reconnect();
}

/**
 * @returns {string} the session old code's requests act for: the window's chat tab's, else the window's home session;
 *   `none` only before the window's page has started
 */
export function sessionHeaderValue() {
    const chat = chatSession?.();
    return (chat === undefined ? startedChat : chat) ?? tabSession() ?? 'none';
}

/**
 * @param {() => string | null | undefined} session the window's chat tab's session as its tabs show it: null while it
 *   has none, undefined until they are read
 */
export function followChatTab(session) {
    chatSession = session;
}

/**
 * Asks the server to start the window's page (`/api/chats/session/start`) until it answers; there is no session to
 * load with until it does.
 * @param {{ session: string | null, from?: string }} body
 * @returns {Promise<{ session: string, chat: string | null }>}
 */
async function started(body) {
    for (let tries = 0; ; tries++) {
        try {
            const response = await globalThis.fetch('/api/chats/session/start', { method: 'POST', headers: requestHeaders(), body: JSON.stringify(body) });
            if (response.ok) {
                const answer = await response.json();
                if (typeof answer?.session === 'string') return { session: answer.session, chat: typeof answer.chat === 'string' ? answer.chat : null };
            }
            console.error(`Starting the window answered ${response.status}; trying again.`);
        } catch (err) {
            console.error('Starting the window failed; trying again:', err);
        }
        await new Promise(resolve => setTimeout(resolve, changeStreamRetryDelayMs(tries)));
    }
}

/**
 * Starts the window's page as `session`, or, with none, as a new window.
 * @param {string | null} session
 */
async function startWindow(session) {
    const answer = await started({ session });
    if (session === null && tabSession() !== null) return;
    startedChat = answer.chat;
    if (answer.session === tabSession()) holdLock(answer.session);
    else setSession(answer.session);
}

/**
 * Moves the window, which shares `from` with another browser tab, to a copy of its own: the server forks every
 * session in its tabs.
 * @param {string} from
 * @param {boolean} [newToken]
 */
async function forkFrom(from, newToken = false) {
    const answer = await started({ session: null, from });
    if (newToken) mintToken();
    startedChat = answer.chat;
    setSession(answer.session);
}

const CHANNEL_NAME = 'st-tab-token';
/** @type {BroadcastChannel | null} */
let channel = null;
let leaving = false;

async function leaveSharedToken() {
    if (leaving) return;
    leaving = true;
    try {
        const session = tabSession();
        if (session === null) mintToken();
        else await forkFrom(session, true);
        if (!ready || session === null) reconnect();
    } catch (err) {
        console.error('Leaving a token shared with another tab failed:', err);
    } finally {
        leaving = false;
    }
}

function watchSharedToken() {
    if (locks() || typeof globalThis.BroadcastChannel === 'undefined') return;
    const loaded = Date.now();
    const tie = Math.random();
    try {
        channel = new globalThis.BroadcastChannel(CHANNEL_NAME);
    } catch {
        return;
    }
    const ch = channel;
    const say = (/** @type {string} */ type) => ch.postMessage({ type, session: tabSession(), token: tabToken(), loaded, tie });
    ch.onmessage = ({ data }) => {
        if (!data || data.token !== tabToken()) return;
        if (data.type === 'hello') say('here');
        if (loaded > data.loaded || (loaded === data.loaded && tie > data.tie)) void leaveSharedToken();
    };
    say('hello');
}

/**
 * @typedef {object} StreamHandlers
 * @property {(message: any) => void} message
 * @property {() => void} open
 * @property {() => void} error
 */

/** @type {StreamHandlers | null} */
let handlers = null;
/** @type {{ kind: 'message' | 'open' | 'error', message?: any }[]} */
const queued = [];
/** @type {EventSource | null} */
let source = null;
let failedTries = 0;
/** @type {(() => void) | null} */
let gotSession = null;

/**
 * @param {'message' | 'open' | 'error'} kind
 * @param {any} [message]
 */
function deliver(kind, message) {
    if (!handlers) {
        queued.push({ kind, message });
        return;
    }
    if (kind === 'message') handlers.message(message);
    else handlers[kind]();
}

/**
 * @param {string} session
 */
function streamUrl(session) {
    const p = new URLSearchParams({ token: tabToken(), device: deviceId(), session });
    return `/api/characters/changes/stream?${p}`;
}

/**
 * @param {boolean} [isRebuild]
 */
function connect(isRebuild = false) {
    const named = tabSession();
    if (named === null) return;
    const es = new EventSource(streamUrl(named));
    source = es;
    let opened = false;
    es.onopen = () => {
        opened = true;
        failedTries = 0;
        deliver('open');
    };
    es.onmessage = (event) => {
        let message;
        try {
            message = JSON.parse(event.data);
        } catch {
            message = null;
        }
        if (source !== es) return;
        if (!takeSessionFrame(message)) deliver('message', message);
    };
    es.onerror = () => {
        if (source !== es) return;
        deliver('error');
        if (named === tabSession() && es.readyState !== EventSource.CLOSED) return;
        es.close();
        if (isRebuild && !opened) failedTries++;
        setTimeout(() => {
            if (source === es) connect(true);
        }, changeStreamRetryDelayMs(failedTries));
    };
}

function reconnect() {
    if (typeof EventSource === 'undefined') return;
    source?.close();
    connect();
}

/** @typedef {{ views: (push: import('/ui/entry.js').ViewPush) => void, connected: () => void }} NewPage */
/** @type {NewPage | null} */
let newPage = null;
/** @type {EventSource | null} the stream the server has started the window on, which carries its views */
let startedOn = null;

/**
 * The new page takes the window's views from the stream; one attached after the stream started is told at once.
 * @param {NewPage} handlers
 */
export function attachNewPage(handlers) {
    newPage = handlers;
    if (startedOn !== null && startedOn === source) handlers.connected();
}

/**
 * @param {any} message
 */
function takeSessionFrame(message) {
    switch (message?.type) {
        case 'session': {
            if (message.held) {
                const es = source;
                es?.close();
                source = null;
                void forkFrom(message.session).then(() => {
                    if (source === null) connect();
                });
                return true;
            }
            if (message.session !== tabSession()) return true;
            gotSession?.();
            gotSession = null;
            startedOn = source;
            newPage?.connected();
            return true;
        }
        case 'views':
            newPage?.views(message);
            return true;
        default:
            return false;
    }
}

/**
 * A page going away lets go of its session's lock and leaves word for the next page of the same tab; one the browser
 * keeps to show again (the back-forward cache) takes the lock again when shown, and forks if another tab took the
 * session meanwhile.
 */
function watchPageLife() {
    globalThis.addEventListener?.('pagehide', () => {
        const session = tabSession();
        if (session !== null) write(globalThis.sessionStorage, LEFT_KEY, session);
        releaseLock?.();
        releaseLock = null;
    });
    globalThis.addEventListener?.('pageshow', (/** @type {{ persisted?: boolean }} */ event) => {
        if (!event.persisted) return;
        write(globalThis.sessionStorage, LEFT_KEY, null);
        void (async () => {
            const session = tabSession();
            if (session !== null && await lockHeld(session)) await forkFrom(session);
            else holdLock(session);
            if (ready && tabSession() === session) reconnect();
        })();
    });
}

/**
 * @param {() => Record<string, string>} headers
 * @returns {Promise<void>}
 */
export function prepareTabSession(headers) {
    requestHeaders = headers;
    preparing ??= (async () => {
        write(globalThis.localStorage, OLD_DEVICE_KEY, null);
        write(globalThis.sessionStorage, OLD_POSITION_KEY, null);
        tabToken();
        watchSharedToken();
        const stored = tabSession();
        const sameTab = stored !== null && read(globalThis.sessionStorage, LEFT_KEY) === stored;
        write(globalThis.sessionStorage, LEFT_KEY, null);
        watchPageLife();
        if (stored !== null && !sameTab && await lockHeld(stored)) await forkFrom(stored);
        else await startWindow(stored);
        if (typeof EventSource !== 'undefined') {
            await new Promise(resolve => {
                const timer = setTimeout(() => resolve(undefined), STREAM_WAIT_MS);
                gotSession = () => {
                    clearTimeout(timer);
                    resolve(undefined);
                };
                connect();
            });
        }
        ready = true;
    })();
    return preparing;
}

/**
 * @param {StreamHandlers} h
 */
export function onChangeStream(h) {
    handlers = h;
    for (const e of queued.splice(0)) deliver(e.kind, e.message);
}

/**
 * @returns {boolean} whether the window has a chat tab, as its tabs show, or its start answered until they are read
 */
export function hasChatTab() {
    const chat = chatSession?.();
    return (chat === undefined ? startedChat : chat) !== null;
}
