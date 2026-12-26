import { openConnection } from '/ui/entry.js';
import { deviceId } from './device-id.js';

/** sessionStorage key for the window's home session, its id on the server. */
const TAB_KEY = 'st:tab-session';
const TOKEN_KEY = 'st:tab-token';
const OLD_DEVICE_KEY = 'st:device-session';
/** Legacy key from before the server stored window tabs; removed on start. */
const OLD_POSITION_KEY = 'st:tab-position';
// Session the previous page of this tab held at pagehide. A reload or restored tab finding it here knows the lock
// belongs to its own previous page, not another tab, so it doesn't fork.
const LEFT_KEY = 'st:tab-left';

/** @type {string | null} set by this page; sessionStorage carries it to the tab's next page */
let inMemory = null;
/** @type {string | null} */
let tokenInMemory = null;
/** @type {string | null} chat tab session from the start response; used until chatSession is available */
let startedChat = null;
/** @type {(() => string | null | undefined) | null} */
let chatSession = null;
let ready = false;
/** Max wait for the connection before loading anyway. */
export const CONNECTION_WAIT_MS = 3000;
const START_RETRY_FIRST_MS = 1000;
const START_RETRY_MAX_MS = 60000;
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
        // Storage unavailable: the session lives in memory only.
    }
}

/**
 * @returns {string | null}
 */
export function tabSession() {
    if (inMemory !== null) return inMemory;
    const stored = read(globalThis.sessionStorage, TAB_KEY);
    return stored === '' ? null : stored;
}

/**
 * @returns {string} throws before prepareTabSession has set a session
 */
export function homeSession() {
    const session = tabSession();
    if (session === null) throw new Error('This tab has no session yet. Reload the page.');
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
    if (ready) connection?.restart();
}

/**
 * @returns {string} `X-ST-Session` for legacy requests: the chat tab's session, else the home session, else `none`
 */
export function sessionHeaderValue() {
    const chat = chatSession?.();
    return (chat === undefined ? startedChat : chat) ?? tabSession() ?? 'none';
}

/**
 * @param {() => string | null | undefined} session the chat tab's session; null when there is no chat tab, undefined
 *   until tabs are loaded
 */
export function followChatTab(session) {
    chatSession = session;
}

/**
 * POSTs /api/chats/session/start, retrying with backoff until it succeeds, since the page can't load without a session.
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
            console.error(`session/start: HTTP ${response.status}, retrying`);
        } catch (err) {
            console.error('session/start: fetch failed, retrying', err);
        }
        await new Promise(resolve => setTimeout(resolve, Math.min(START_RETRY_FIRST_MS * 2 ** tries, START_RETRY_MAX_MS)));
    }
}

/**
 * @param {string | null} session null starts a new window
 */
async function startWindow(session) {
    const answer = await started({ session });
    if (session === null && tabSession() !== null) return;
    startedChat = answer.chat;
    if (answer.session === tabSession()) holdLock(answer.session);
    else setSession(answer.session);
}

/**
 * Forks the window off `from`, which another browser tab also holds; the server copies every session in its tabs.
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
        if (!ready || session === null) connection?.restart();
    } catch (err) {
        console.error('leaveSharedToken: fork failed', err);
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

/** @typedef {import('/ui/entry.js').Refusal} Refusal */

/**
 * @typedef {object} ConnectionHandlers
 * @property {() => void} open
 * @property {() => void} lost
 * @property {(reason: Refusal) => void} refused why the server isn't reached while normal requests work
 */

/**
 * @typedef {object} NoticeHandlers for the old page
 * @property {(notice: any) => void} message
 * @property {() => void} missed notices were lost, so what they are about must be read again
 */

/**
 * Keeps events until there are handlers for them.
 * @template T
 */
function handlersOf() {
    /** @type {T | null} */
    let handlers = null;
    /** @type {((to: T) => void)[]} */
    const queued = [];
    return {
        /** @param {(to: T) => void} event */
        tell(event) {
            if (handlers) event(handlers);
            else queued.push(event);
        },
        /** @param {T} to */
        set(to) {
            handlers = to;
            for (const each of queued.splice(0)) each(to);
        },
    };
}

/** @type {ReturnType<typeof handlersOf<ConnectionHandlers>>} */
const state = handlersOf();
/** @type {ReturnType<typeof handlersOf<NoticeHandlers>>} */
const notices = handlersOf();
let openedBefore = false;

/** @type {import('/ui/entry.js').PageConnection | null} */
let connection = null;
/** @type {Promise<unknown>} resolves once the window has its session */
let sessionStarted = Promise.resolve();
/** @type {(() => void) | null} */
let gotSession = null;

/**
 * @typedef {object} Login
 * @property {string | null} ticket for the connection, from the response that had the CSRF token
 * @property {() => Promise<string | null>} renew gets a new CSRF token and ticket
 */

/** @param {Login} login */
function connect(login) {
    // The server makes tickets only where the browser may not send the login with a connection.
    const usesTickets = login.ticket !== null;
    let ticket = login.ticket;
    connection = openConnection({
        path: '/api/ui/connection',
        async ticket() {
            const unused = ticket;
            ticket = null;
            return usesTickets ? unused ?? await login.renew() : null;
        },
        async hello(renew) {
            await sessionStarted;
            if (renew) await login.renew();
            return { csrf: requestHeaders()['X-CSRF-Token'], session: homeSession(), tab: tabToken(), device: deviceId() };
        },
        opened(resumed) {
            gotSession?.();
            gotSession = null;
            if (!resumed) {
                if (newPage) newPage.connected();
                else unknown = true;
                if (openedBefore) notices.tell(to => to.missed());
            }
            openedBefore = true;
            state.tell(to => to.open());
        },
        lost: () => state.tell(to => to.lost()),
        refused: reason => state.tell(to => to.refused(reason)),
        async held() {
            await forkFrom(homeSession());
            if (!ready) connection?.restart();
        },
        receive(message) {
            if (message.type === 'views') newPage?.views(/** @type {import('/ui/entry.js').ViewPush} */ (message));
            else notices.tell(to => to.message(message));
        },
    });
}

/**
 * Sends an action over the window's connection.
 * @type {import('/ui/entry.js').PageConnection['act']}
 */
export function act(session, type, payload, file, as) {
    if (!connection) throw new Error('This tab has no connection yet. Reload the page.');
    return connection.act(session, type, payload, file, as);
}

/** @typedef {{ views: (push: import('/ui/entry.js').ViewPush) => void, connected: () => void }} NewPage */
/** @type {NewPage | null} */
let newPage = null;
/** Whether the server knows nothing about the window yet, and `newPage` wasn't there to tell it. */
let unknown = false;

/**
 * `views` gets the new page's pushes; `connected` is called whenever the server knows nothing about the window.
 * @param {NewPage} page
 */
export function attachNewPage(page) {
    newPage = page;
    if (unknown) page.connected();
    unknown = false;
}

/**
 * On pagehide, releases the session lock and writes LEFT_KEY for the tab's next page. On a back-forward cache restore,
 * retakes the lock, or forks if another tab took the session meanwhile.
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
        })();
    });
}

/**
 * Gives the window its session and connects it.
 * @param {() => Record<string, string>} headers
 * @param {Login} login
 * @returns {Promise<void>}
 */
export function prepareTabSession(headers, login) {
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
        const taken = stored !== null && !sameTab && await lockHeld(stored);
        const welcomed = new Promise(resolve => gotSession = () => resolve(undefined));
        sessionStarted = taken ? forkFrom(stored) : startWindow(stored);
        connect(login);
        await sessionStarted;
        await Promise.race([welcomed, new Promise(resolve => setTimeout(resolve, CONNECTION_WAIT_MS))]);
        ready = true;
    })();
    return preparing;
}

/**
 * What happened before is told now.
 * @param {ConnectionHandlers} to
 */
export function onConnection(to) {
    state.set(to);
}

/**
 * Notices that came before are told now.
 * @param {NoticeHandlers} to
 */
export function onNotices(to) {
    notices.set(to);
}

/**
 * @returns {boolean} from chatSession, or the start response until tabs are loaded
 */
export function hasChatTab() {
    const chat = chatSession?.();
    return (chat === undefined ? startedChat : chat) !== null;
}
