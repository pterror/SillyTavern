import { describe, test, expect, beforeEach, afterEach, jest } from 'bun:test';
import { advanceTimersByTimeAsync } from './util/fake-timers.js';
import { resetModules } from './util/reset-modules.js';

function storage() {
    const m = new Map();
    return {
        getItem: k => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, String(v)),
        removeItem: k => m.delete(k),
    };
}

/**
 * What the page said to the server each time it connected.
 * @type {{ session: string, tab: string }[]}
 */
let hellos;
/** @type {any} what the page gave its connection */
let options;
/** Whether the server answers a hello by itself. */
let answering = false;
/** @type {string[]} */
let othersLocks;
/** @type {string[]} */
let ourLocks;
/** @type {any[]} */
let starts;
let made = 0;

/** @param {any} given */
function fakeConnection(given) {
    options = given;
    const connect = async () => {
        hellos.push(await options.hello(false));
        if (answering) options.opened(false);
    };
    void connect();
    return { act: async () => ({ ok: true, at: null }), restart: () => void connect(), wake: () => {}, close: () => {} };
}

/** @type {any[]} */
let channels;

class FakeChannel {
    /** @param {string} name */
    constructor(name) {
        this.name = name;
        /** @type {any[]} */
        this.posted = [];
        channels.push(this);
    }
    /** @param {any} data */
    postMessage(data) {
        this.posted.push(data);
    }
    /** @param {any} data */
    hear(data) {
        this.onmessage?.({ data });
    }
}

function withoutLocks() {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
}

const lastHello = () => hellos[hellos.length - 1];
const forks = () => starts.filter(body => body.from);
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

const prepare = (/** @type {any} */ tab) => tab.prepareTabSession(() => ({ 'X-CSRF-Token': 't' }), { ticket: null, renew: async () => null });

async function load() {
    resetModules();
    return await import('../public/scripts/tab-session.js');
}

beforeEach(() => {
    channels = [];
    globalThis.BroadcastChannel = FakeChannel;
    hellos = [];
    answering = false;
    othersLocks = [];
    ourLocks = [];
    starts = [];
    made = 0;
    globalThis.localStorage = storage();
    globalThis.sessionStorage = storage();
    globalThis.fakeConnection = fakeConnection;
    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
            locks: {
                query: async () => ({ held: [...othersLocks, ...ourLocks].map(name => ({ name })) }),
                request: (/** @type {string} */ name, /** @type {() => Promise<unknown>} */ cb) => {
                    ourLocks.push(name);
                    return cb().then(() => ourLocks.splice(ourLocks.indexOf(name), 1));
                },
            },
        },
    });
    globalThis.fetch = async (url, init) => {
        expect(url).toBe('/api/chats/session/start');
        const body = JSON.parse(init.body);
        starts.push(body);
        const session = body.session ?? (body.from ? `fork-of-${body.from}` : `new-${++made}`);
        return { ok: true, status: 200, json: async () => ({ session, chat: `chat-of-${session}` }) };
    };
});

describe('prepareTabSession', () => {
    test('starts a session via /api/chats/session/start before saying hello', async () => {
        const tab = await load();
        const ready = prepare(tab);
        expect(tab.sessionHeaderValue()).toBe('none');
        await tick();
        expect(starts).toEqual([{ session: null }]);
        expect(tab.tabSession()).toBe('new-1');
        expect(tab.sessionHeaderValue()).toBe('chat-of-new-1');
        expect(lastHello()).toMatchObject({ csrf: 't', session: 'new-1', tab: tab.tabToken() });
        options.opened(false);
        await ready;
        expect(ourLocks).toEqual(['st-session:new-1']);
    });

    test('reuses stored st:tab-session and st:tab-token on reload', async () => {
        globalThis.sessionStorage.setItem('st:tab-session', 's2');
        globalThis.sessionStorage.setItem('st:tab-token', 'token-abc');
        const tab = await load();
        const ready = prepare(tab);
        await tick();
        expect(tab.tabSession()).toBe('s2');
        expect(lastHello().session).toBe('s2');
        expect(lastHello().tab).toBe('token-abc');
        options.opened(false);
        await ready;
        expect(starts).toEqual([{ session: 's2' }]);
        expect(tab.tabSession()).toBe('s2');
    });

    test('forks the stored session when another tab holds its lock', async () => {
        globalThis.sessionStorage.setItem('st:tab-session', 's3');
        othersLocks = ['st-session:s3'];
        const tab = await load();
        const ready = prepare(tab);
        await tick();
        await tick();
        expect(starts).toEqual([{ session: null, from: 's3' }]);
        expect(lastHello().session).toBe('fork-of-s3');
        options.opened(false);
        await ready;
        expect(tab.tabSession()).toBe('fork-of-s3');
        expect(tab.sessionHeaderValue()).toBe('chat-of-fork-of-s3');
        expect(ourLocks).toEqual(['st-session:fork-of-s3']);
    });

    test('keeps the stored session when st:tab-left marks the held lock as the previous page', async () => {
        globalThis.sessionStorage.setItem('st:tab-session', 's6');
        globalThis.sessionStorage.setItem('st:tab-left', 's6');
        othersLocks = ['st-session:s6'];
        const tab = await load();
        const ready = prepare(tab);
        await tick();
        await tick();
        expect(starts).toEqual([{ session: 's6' }]);
        expect(lastHello().session).toBe('s6');
        options.opened(false);
        await ready;
        expect(tab.tabSession()).toBe('s6');
        expect(ourLocks).toEqual(['st-session:s6']);
        expect(globalThis.sessionStorage.getItem('st:tab-left')).toBeFalsy();
    });

    test('retries /api/chats/session/start until it succeeds, saying no hello meanwhile', async () => {
        jest.useFakeTimers();
        try {
            globalThis.sessionStorage.setItem('st:tab-session', 's5');
            const answer = globalThis.fetch;
            let failures = 2;
            globalThis.fetch = async (url, init) => {
                if (failures-- > 0) throw new Error('server restarting');
                return answer(url, init);
            };
            const error = jest.spyOn(console, 'error').mockImplementation(() => {});
            const tab = await load();
            let loaded = false;
            const ready = prepare(tab).then(() => loaded = true);
            await advanceTimersByTimeAsync(0);
            expect(hellos).toEqual([]);
            await advanceTimersByTimeAsync(60000);
            expect(starts).toEqual([{ session: 's5' }]);
            options.opened(false);
            await ready;
            expect(loaded).toBe(true);
            expect(tab.tabSession()).toBe('s5');
            error.mockRestore();
        } finally {
            jest.useRealTimers();
        }
    });

    test('forks when another tab has the session', async () => {
        globalThis.sessionStorage.setItem('st:tab-session', 's4');
        const tab = await load();
        const ready = prepare(tab);
        await tick();
        options.held();
        await tick();
        await tick();
        expect(forks()).toEqual([{ session: null, from: 's4' }]);
        expect(lastHello().session).toBe('fork-of-s4');
        options.opened(false);
        await ready;
        expect(tab.tabSession()).toBe('fork-of-s4');
    });

});

describe('onNotices', () => {
    test('passes notices to the listener, including ones received before it subscribed', async () => {
        const tab = await load();
        const ready = prepare(tab);
        await tick();
        options.opened(false);
        await ready;
        options.receive({ type: 'tags-changed' });
        /** @type {any[]} */
        const got = [];
        tab.onNotices({ message: m => got.push(m), missed: () => got.push('missed') });
        options.receive({ type: 'views-changed' });
        expect(got).toEqual([{ type: 'tags-changed' }, { type: 'views-changed' }]);
        options.lost();
        options.opened(true);
        expect(got.length).toBe(2);
        options.lost();
        options.opened(false);
        expect(got.at(-1)).toBe('missed');
    });
});

describe('the window\'s session', () => {
    test('sessionHeaderValue returns the followChatTab session once set, else homeSession', async () => {
        answering = true;
        const tab = await load();
        await prepare(tab);
        expect(tab.sessionHeaderValue()).toBe('chat-of-new-1');
        expect(tab.hasChatTab()).toBe(true);
        /** @type {string | null | undefined} */
        let shown;
        tab.followChatTab(() => shown);
        expect(tab.sessionHeaderValue()).toBe('chat-of-new-1');
        shown = 'opened';
        expect(tab.sessionHeaderValue()).toBe('opened');
        shown = null;
        expect(tab.sessionHeaderValue()).toBe('new-1');
        expect(tab.hasChatTab()).toBe(false);
    });

    test('prepareTabSession removes legacy st:tab-position', async () => {
        answering = true;
        globalThis.sessionStorage.setItem('st:tab-position', JSON.stringify({ length: 2, cursor: 2 }));
        const tab = await load();
        await prepare(tab);
        expect(globalThis.sessionStorage.getItem('st:tab-position')).toBeNull();
    });

    test('keeps the session in memory when sessionStorage.setItem throws', async () => {
        answering = true;
        const kept = storage();
        globalThis.sessionStorage = { ...kept, setItem: () => { throw new Error('full'); } };
        const tab = await load();
        await prepare(tab);
        expect(tab.tabSession()).toBe('new-1');
        expect(tab.homeSession()).toBe('new-1');
        expect(tab.sessionHeaderValue()).toBe('chat-of-new-1');
    });

    test('keeps the session in memory when storage access throws', async () => {
        answering = true;
        const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => {} };
        globalThis.sessionStorage = broken;
        globalThis.localStorage = broken;
        const tab = await load();
        await prepare(tab);
        expect(tab.tabSession()).toBe('new-1');
    });
});

describe('st-tab-token channel without Web Locks', () => {
    async function openTab() {
        globalThis.sessionStorage.setItem('st:tab-session', 's9');
        globalThis.sessionStorage.setItem('st:tab-token', 'tok-9tok-9');
        withoutLocks();
        const tab = await load();
        const ready = prepare(tab);
        await tick();
        options.opened(false);
        await ready;
        return tab;
    }

    test('posts hello with session and token without waiting for a reply', async () => {
        const tab = await openTab();
        expect(channels.length).toBe(1);
        expect(channels[0].name).toBe('st-tab-token');
        const [hello] = channels[0].posted;
        expect(hello).toMatchObject({ type: 'hello', session: 's9', token: 'tok-9tok-9' });
        expect(typeof hello.loaded).toBe('number');
        expect(typeof hello.tie).toBe('number');
        expect(forks()).toEqual([]);
        expect(tab.tabSession()).toBe('s9');
    });

    test('answers a later hello with here and keeps its token', async () => {
        const tab = await openTab();
        const { loaded, tie } = channels[0].posted[0];
        channels[0].hear({ type: 'hello', session: 's9', token: 'tok-9tok-9', loaded: loaded + 5, tie });
        await tick();
        expect(channels[0].posted[1]).toMatchObject({ type: 'here', token: 'tok-9tok-9', loaded, tie });
        expect(forks()).toEqual([]);
        expect(tab.tabToken()).toBe('tok-9tok-9');
        expect(tab.tabSession()).toBe('s9');
    });

    test('forks with a new token on here from an earlier-loaded tab', async () => {
        const tab = await openTab();
        const { loaded, tie } = channels[0].posted[0];
        channels[0].hear({ type: 'here', session: 's9', token: 'tok-9tok-9', loaded: loaded - 5, tie });
        await tick();
        await tick();
        expect(channels[0].posted.length).toBe(1);
        expect(forks()).toEqual([{ session: null, from: 's9' }]);
        expect(tab.tabToken()).not.toBe('tok-9tok-9');
        expect(tab.tabSession()).toBe('fork-of-s9');
        expect(lastHello().session).toBe('fork-of-s9');
        expect(lastHello().tab).toBe(tab.tabToken());
        expect(tab.sessionHeaderValue()).toBe('chat-of-fork-of-s9');
        channels[0].hear({ type: 'here', session: 's9', token: 'tok-9tok-9', loaded: loaded - 9, tie });
        await tick();
        expect(forks().length).toBe(1);
    });

    test('breaks equal loaded times by tie', async () => {
        const tab = await openTab();
        const { loaded, tie } = channels[0].posted[0];
        channels[0].hear({ type: 'here', token: 'tok-9tok-9', loaded, tie: tie + 0.5 });
        await tick();
        expect(forks()).toEqual([]);
        channels[0].hear({ type: 'here', token: 'tok-9tok-9', loaded, tie: tie - 0.5 });
        await tick();
        await tick();
        expect(forks().length).toBe(1);
        expect(tab.tabSession()).toBe('fork-of-s9');
    });

    test('ignores hello with a different token', async () => {
        const tab = await openTab();
        const { loaded, tie } = channels[0].posted[0];
        channels[0].hear({ type: 'hello', session: 's1', token: 'other-tab-token', loaded: loaded - 5, tie });
        await tick();
        expect(channels[0].posted.length).toBe(1);
        expect(forks()).toEqual([]);
        expect(tab.tabToken()).toBe('tok-9tok-9');
    });

    test('replaces a duplicated token without forking when no session is stored', async () => {
        globalThis.sessionStorage.setItem('st:tab-token', 'tok-9tok-9');
        withoutLocks();
        const tab = await load();
        const ready = prepare(tab);
        const { loaded, tie } = channels[0].posted[0];
        channels[0].hear({ type: 'here', token: 'tok-9tok-9', loaded: loaded - 1, tie });
        await tick();
        expect(forks()).toEqual([]);
        expect(tab.tabToken()).not.toBe('tok-9tok-9');
        await tick();
        expect(lastHello().tab).toBe(tab.tabToken());
        options.opened(false);
        await ready;
    });

    test('opens no channel where Web Locks exist', async () => {
        const tab = await load();
        const ready = prepare(tab);
        await tick();
        options.opened(false);
        await ready;
        expect(channels).toEqual([]);
    });
});

describe('CONNECTION_WAIT_MS', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test('resolves with the started session when the connection does not open in time', async () => {
        const tab = await load();
        let loaded = false;
        const ready = prepare(tab).then(() => loaded = true);
        await advanceTimersByTimeAsync(tab.CONNECTION_WAIT_MS - 1);
        expect(loaded).toBe(false);
        await advanceTimersByTimeAsync(1);
        await ready;
        expect(tab.tabSession()).toBe('new-1');
        const before = hellos.length;
        options.opened(false);
        expect(hellos.length).toBe(before);
        expect(tab.tabSession()).toBe('new-1');
    });

    test('resolves with the stored session when the connection does not open in time', async () => {
        globalThis.sessionStorage.setItem('st:tab-session', 's13');
        const tab = await load();
        const ready = prepare(tab);
        await advanceTimersByTimeAsync(tab.CONNECTION_WAIT_MS);
        await ready;
        expect(tab.tabSession()).toBe('s13');
        expect(lastHello().session).toBe('s13');
        options.opened(false);
        expect(tab.tabSession()).toBe('s13');
    });

    test('resolves without waiting once connected', async () => {
        const tab = await load();
        const ready = prepare(tab);
        await advanceTimersByTimeAsync(0);
        options.opened(false);
        await ready;
        await advanceTimersByTimeAsync(tab.CONNECTION_WAIT_MS * 2);
        expect(tab.tabSession()).toBe('new-1');
    });
});
