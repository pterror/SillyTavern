import { describe, test, expect, beforeEach, afterEach, jest } from '@jest/globals';

function storage() {
    const m = new Map();
    return {
        getItem: k => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, String(v)),
        removeItem: k => m.delete(k),
    };
}

const V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** @type {any[]} */
let streams;
/** @type {string[]} */
let othersLocks;
/** @type {string[]} */
let ourLocks;
/** @type {any[]} */
let forks;

class FakeEventSource {
    /** @param {string} url */
    constructor(url) {
        this.url = new URL(url, 'http://localhost');
        this.closed = false;
        streams.push(this);
    }
    close() {
        this.closed = true;
    }
    /** @param {object} frame */
    send(frame) {
        this.onmessage?.({ data: JSON.stringify(frame) });
    }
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

const lastStream = () => streams[streams.length - 1];
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

async function load() {
    /** @type {any} */
    let mod;
    await jest.isolateModulesAsync(async () => {
        mod = await import('../public/scripts/tab-session.js');
    });
    return mod;
}

beforeEach(() => {
    channels = [];
    globalThis.BroadcastChannel = FakeChannel;
    streams = [];
    othersLocks = [];
    ourLocks = [];
    forks = [];
    globalThis.localStorage = storage();
    globalThis.sessionStorage = storage();
    globalThis.EventSource = FakeEventSource;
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
        expect(url).toBe('/api/chats/session/fork');
        const body = JSON.parse(init.body);
        forks.push(body);
        return { ok: true, status: 200, json: async () => ({ session: `fork-of-${body.from}` }) };
    };
});

describe('tab session', () => {
    test('sends no session until the server gives one', async () => {
        const tab = await load();
        const ready = tab.prepareTabSession(() => ({ 'X-CSRF-Token': 't' }));
        await tick();
        expect(tab.sessionHeaderValue()).toBe('none');
        expect(lastStream().url.searchParams.get('claim')).toBe('1');
        expect(lastStream().url.searchParams.get('session')).toBeNull();
        const token = lastStream().url.searchParams.get('token');
        lastStream().send({ type: 'session', session: 's1', held: false, position: { length: 3, cursor: 2 } });
        await ready;
        expect(tab.sessionHeaderValue()).toBe('s1');
        expect(tab.tabPosition()).toEqual({ length: 3, cursor: 2 });
        expect(ourLocks).toEqual(['st-session:s1']);
        lastStream().onopen();
        lastStream().onerror();
        await new Promise(resolve => setTimeout(resolve, 1100));
        expect(lastStream().url.searchParams.get('session')).toBe('s1');
        expect(lastStream().url.searchParams.get('token')).toBe(token);
    });

    test('keeps its session on reload', async () => {
        globalThis.sessionStorage.setItem('st:tab-session', 's2');
        globalThis.sessionStorage.setItem('st:tab-token', 'token-abc');
        const tab = await load();
        const ready = tab.prepareTabSession(() => ({ 'X-CSRF-Token': 't' }));
        await tick();
        expect(tab.sessionHeaderValue()).toBe('s2');
        expect(lastStream().url.searchParams.get('session')).toBe('s2');
        expect(lastStream().url.searchParams.get('token')).toBe('token-abc');
        lastStream().send({ type: 'session', session: 's2', held: false, position: { length: 1, cursor: 1 } });
        await ready;
        expect(forks).toEqual([]);
        expect(tab.tabSession()).toBe('s2');
    });

    test('forks the session of a duplicated tab', async () => {
        globalThis.sessionStorage.setItem('st:tab-session', 's3');
        globalThis.sessionStorage.setItem('st:tab-position', JSON.stringify({ length: 5, cursor: 4 }));
        othersLocks = ['st-session:s3'];
        const tab = await load();
        const ready = tab.prepareTabSession(() => ({ 'X-CSRF-Token': 't' }));
        await tick();
        await tick();
        expect(forks).toEqual([{ from: 's3', length: 5, cursor: 4 }]);
        expect(lastStream().url.searchParams.get('session')).toBe('fork-of-s3');
        lastStream().send({ type: 'session', session: 'fork-of-s3', held: false, position: { length: 5, cursor: 4 } });
        await ready;
        expect(tab.sessionHeaderValue()).toBe('fork-of-s3');
        expect(ourLocks).toEqual(['st-session:fork-of-s3']);
    });

    test('keeps its session on a reload that finds the page before it still holding it', async () => {
        globalThis.sessionStorage.setItem('st:tab-session', 's6');
        globalThis.sessionStorage.setItem('st:tab-left', 's6');
        othersLocks = ['st-session:s6'];
        const tab = await load();
        const ready = tab.prepareTabSession(() => ({ 'X-CSRF-Token': 't' }));
        await tick();
        await tick();
        expect(forks).toEqual([]);
        expect(lastStream().url.searchParams.get('session')).toBe('s6');
        lastStream().send({ type: 'session', session: 's6', held: false, position: null });
        await ready;
        expect(tab.sessionHeaderValue()).toBe('s6');
        expect(ourLocks).toEqual(['st-session:s6']);
        expect(globalThis.sessionStorage.getItem('st:tab-left')).toBeFalsy();
    });

    test('loads with a session of its own when the fork fails', async () => {
        globalThis.sessionStorage.setItem('st:tab-session', 's5');
        globalThis.sessionStorage.setItem('st:tab-position', JSON.stringify({ length: 5, cursor: 4 }));
        othersLocks = ['st-session:s5'];
        globalThis.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        const tab = await load();
        const ready = tab.prepareTabSession(() => ({ 'X-CSRF-Token': 't' }));
        await tick();
        await tick();
        const own = lastStream().url.searchParams.get('session');
        expect(own).not.toBeNull();
        expect(own).not.toBe('s5');
        lastStream().send({ type: 'session', session: own, held: false, position: null });
        await ready;
        expect(tab.sessionHeaderValue()).toBe(own);
        error.mockRestore();
    });

    test('forks a restored tab whose session was taken', async () => {
        globalThis.sessionStorage.setItem('st:tab-session', 's4');
        globalThis.sessionStorage.setItem('st:tab-position', JSON.stringify({ length: 2, cursor: 2 }));
        const tab = await load();
        const ready = tab.prepareTabSession(() => ({ 'X-CSRF-Token': 't' }));
        await tick();
        const first = lastStream();
        first.send({ type: 'session', session: 's4', held: true, position: null });
        await tick();
        await tick();
        expect(first.closed).toBe(true);
        expect(forks).toEqual([{ from: 's4', length: 2, cursor: 2 }]);
        expect(lastStream().url.searchParams.get('session')).toBe('fork-of-s4');
        lastStream().send({ type: 'session', session: 'fork-of-s4', held: false, position: { length: 2, cursor: 2 } });
        await ready;
        expect(tab.sessionHeaderValue()).toBe('fork-of-s4');
    });

    test('keeps its place as the session moves', async () => {
        const tab = await load();
        const ready = tab.prepareTabSession(() => ({ 'X-CSRF-Token': 't' }));
        await tick();
        lastStream().send({ type: 'session', session: 's5', held: false, position: null });
        await ready;
        lastStream().send({ type: 'session-position', position: { length: 4, cursor: 3 } });
        expect(tab.tabPosition()).toEqual({ length: 4, cursor: 3 });
        lastStream().send({ type: 'tags-changed' });
        /** @type {any[]} */
        const got = [];
        tab.onChangeStream({ message: m => got.push(m), open: () => {}, error: () => {} });
        lastStream().send({ type: 'views-changed' });
        expect(got).toEqual([{ type: 'tags-changed' }, { type: 'views-changed' }]);
    });

    test('leaves the tab without a session after a delete', async () => {
        const tab = await load();
        const ready = tab.prepareTabSession(() => ({ 'X-CSRF-Token': 't' }));
        await tick();
        lastStream().send({ type: 'session', session: 's6', held: false, position: null });
        await ready;
        const before = streams.length;
        tab.sessionDeleted();
        expect(tab.tabSession()).toBeNull();
        expect(streams.length).toBe(before);
        const made = tab.sessionHeaderValue();
        expect(made).toMatch(V7);
        expect(lastStream().url.searchParams.get('session')).toBe(made);
        expect(lastStream().url.searchParams.get('claim')).toBeNull();
    });
});

describe('session responses', () => {
    test('follows moved and deleted sessions in fetch and jQuery responses', async () => {
        globalThis.EventSource = undefined;
        const tab = await load();
        await tab.prepareTabSession(() => ({ 'X-CSRF-Token': 't' }));
        /** @type {Record<string, string>} */
        let next = {};
        /** @type {Function | null} */
        let onAjax = null;
        const scope = {
            fetch: async () => ({ headers: new Map(Object.entries(next)) }),
            document: {},
            jQuery: () => ({ ajaxComplete: (/** @type {Function} */ f) => { onAjax = f; } }),
        };
        tab.observeSessionHeaders(scope);
        next = { [tab.SESSION_MOVED_HEADER]: 's6' };
        await scope.fetch();
        expect(tab.sessionHeaderValue()).toBe('s6');
        next = {};
        await scope.fetch();
        expect(tab.sessionHeaderValue()).toBe('s6');
        next = { [tab.SESSION_DELETED_HEADER]: '1' };
        await scope.fetch();
        expect(tab.tabSession()).toBeNull();
        /** @type {any} */ (onAjax)(null, { getResponseHeader: (/** @type {string} */ n) => (n === tab.SESSION_MOVED_HEADER ? 's7' : null) });
        expect(tab.sessionHeaderValue()).toBe('s7');
    });

    test('keeps the session in memory without storage', async () => {
        globalThis.EventSource = undefined;
        const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => {} };
        globalThis.sessionStorage = broken;
        globalThis.localStorage = broken;
        const tab = await load();
        await tab.prepareTabSession(() => ({ 'X-CSRF-Token': 't' }));
        const made = tab.sessionHeaderValue();
        expect(made).toMatch(V7);
        expect(tab.sessionHeaderValue()).toBe(made);
        tab.sessionMoved('s8');
        expect(tab.sessionHeaderValue()).toBe('s8');
        tab.sessionDeleted();
        expect(tab.tabSession()).toBeNull();
    });
});

describe('tabs sharing a token without Web Locks', () => {
    async function openTab() {
        globalThis.sessionStorage.setItem('st:tab-session', 's9');
        globalThis.sessionStorage.setItem('st:tab-token', 'tok-9tok-9');
        globalThis.sessionStorage.setItem('st:tab-position', JSON.stringify({ length: 2, cursor: 2 }));
        withoutLocks();
        const tab = await load();
        const ready = tab.prepareTabSession(() => ({ 'X-CSRF-Token': 't' }));
        await tick();
        lastStream().send({ type: 'session', session: 's9', held: false, position: { length: 2, cursor: 2 } });
        await ready;
        return tab;
    }

    test('announces its session without waiting for a response', async () => {
        const tab = await openTab();
        expect(channels.length).toBe(1);
        expect(channels[0].name).toBe('st-tab-token');
        const [hello] = channels[0].posted;
        expect(hello).toMatchObject({ type: 'hello', session: 's9', token: 'tok-9tok-9' });
        expect(typeof hello.loaded).toBe('number');
        expect(typeof hello.tie).toBe('number');
        expect(forks).toEqual([]);
        expect(tab.tabSession()).toBe('s9');
    });

    test('keeps the session and token of the earlier tab', async () => {
        const tab = await openTab();
        const { loaded, tie } = channels[0].posted[0];
        channels[0].hear({ type: 'hello', session: 's9', token: 'tok-9tok-9', loaded: loaded + 5, tie });
        await tick();
        expect(channels[0].posted[1]).toMatchObject({ type: 'here', token: 'tok-9tok-9', loaded, tie });
        expect(forks).toEqual([]);
        expect(tab.tabToken()).toBe('tok-9tok-9');
        expect(tab.tabSession()).toBe('s9');
    });

    test('forks the later tab with a new token', async () => {
        const tab = await openTab();
        const { loaded, tie } = channels[0].posted[0];
        channels[0].hear({ type: 'here', session: 's9', token: 'tok-9tok-9', loaded: loaded - 5, tie });
        await tick();
        await tick();
        expect(channels[0].posted.length).toBe(1);
        expect(forks).toEqual([{ from: 's9', length: 2, cursor: 2 }]);
        expect(tab.tabToken()).not.toBe('tok-9tok-9');
        expect(tab.tabSession()).toBe('fork-of-s9');
        expect(lastStream().url.searchParams.get('session')).toBe('fork-of-s9');
        expect(lastStream().url.searchParams.get('token')).toBe(tab.tabToken());
        expect(streams[0].closed).toBe(true);
        expect(tab.tabPosition()).toEqual({ length: 2, cursor: 2 });
        channels[0].hear({ type: 'here', session: 's9', token: 'tok-9tok-9', loaded: loaded - 9, tie });
        await tick();
        expect(forks.length).toBe(1);
    });

    test('breaks load-time ties by the random number', async () => {
        const tab = await openTab();
        const { loaded, tie } = channels[0].posted[0];
        channels[0].hear({ type: 'here', token: 'tok-9tok-9', loaded, tie: tie + 0.5 });
        await tick();
        expect(forks).toEqual([]);
        channels[0].hear({ type: 'here', token: 'tok-9tok-9', loaded, tie: tie - 0.5 });
        await tick();
        await tick();
        expect(forks.length).toBe(1);
        expect(tab.tabSession()).toBe('fork-of-s9');
    });

    test('ignores the token of another tab', async () => {
        const tab = await openTab();
        const { loaded, tie } = channels[0].posted[0];
        channels[0].hear({ type: 'hello', session: 's1', token: 'other-tab-token', loaded: loaded - 5, tie });
        await tick();
        expect(channels[0].posted.length).toBe(1);
        expect(forks).toEqual([]);
        expect(tab.tabToken()).toBe('tok-9tok-9');
    });

    test('takes a new token without a session', async () => {
        globalThis.sessionStorage.setItem('st:tab-token', 'tok-9tok-9');
        withoutLocks();
        const tab = await load();
        const ready = tab.prepareTabSession(() => ({ 'X-CSRF-Token': 't' }));
        await tick();
        const { loaded, tie } = channels[0].posted[0];
        channels[0].hear({ type: 'here', token: 'tok-9tok-9', loaded: loaded - 1, tie });
        await tick();
        expect(forks).toEqual([]);
        expect(lastStream().url.searchParams.get('token')).toBe(tab.tabToken());
        expect(tab.tabToken()).not.toBe('tok-9tok-9');
        expect(lastStream().url.searchParams.get('claim')).toBe('1');
        lastStream().send({ type: 'session', session: 's10', held: false, position: null });
        await ready;
    });

    test('opens no channel where Web Locks exist', async () => {
        const tab = await load();
        const ready = tab.prepareTabSession(() => ({ 'X-CSRF-Token': 't' }));
        await tick();
        lastStream().send({ type: 'session', session: 's11', held: false, position: null });
        await ready;
        expect(channels).toEqual([]);
    });
});

describe('unresponsive stream', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test('takes the session the stream gives after the wait', async () => {
        const tab = await load();
        let loaded = false;
        const ready = tab.prepareTabSession(() => ({ 'X-CSRF-Token': 't' })).then(() => loaded = true);
        await jest.advanceTimersByTimeAsync(tab.STREAM_WAIT_MS - 1);
        expect(loaded).toBe(false);
        await jest.advanceTimersByTimeAsync(1);
        await ready;
        expect(tab.sessionHeaderValue()).toBe('none');
        expect(tab.tabSession()).toBeNull();
        const stream = lastStream();
        expect(stream.url.searchParams.get('claim')).toBe('1');
        const before = streams.length;
        stream.send({ type: 'session', session: 's12', held: false, position: { length: 1, cursor: 1 } });
        expect(streams.length).toBe(before);
        expect(tab.sessionHeaderValue()).toBe('s12');
        expect(tab.tabPosition()).toEqual({ length: 1, cursor: 1 });
    });

    test('keeps a stored session', async () => {
        globalThis.sessionStorage.setItem('st:tab-session', 's13');
        const tab = await load();
        const ready = tab.prepareTabSession(() => ({ 'X-CSRF-Token': 't' }));
        await jest.advanceTimersByTimeAsync(tab.STREAM_WAIT_MS);
        await ready;
        expect(tab.sessionHeaderValue()).toBe('s13');
        expect(lastStream().url.searchParams.get('session')).toBe('s13');
        lastStream().send({ type: 'session', session: 's13', held: false, position: null });
        expect(tab.sessionHeaderValue()).toBe('s13');
    });

    test('keeps a session the server moves meanwhile', async () => {
        const tab = await load();
        const ready = tab.prepareTabSession(() => ({ 'X-CSRF-Token': 't' }));
        await jest.advanceTimersByTimeAsync(tab.STREAM_WAIT_MS);
        await ready;
        tab.sessionMoved('s14');
        expect(tab.sessionHeaderValue()).toBe('s14');
        expect(lastStream().url.searchParams.get('session')).toBe('s14');
    });

    test('adds no wait when the stream responds in time', async () => {
        const tab = await load();
        const ready = tab.prepareTabSession(() => ({ 'X-CSRF-Token': 't' }));
        await jest.advanceTimersByTimeAsync(0);
        lastStream().send({ type: 'session', session: 's15', held: false, position: null });
        await ready;
        await jest.advanceTimersByTimeAsync(tab.STREAM_WAIT_MS * 2);
        expect(tab.sessionHeaderValue()).toBe('s15');
    });
});
