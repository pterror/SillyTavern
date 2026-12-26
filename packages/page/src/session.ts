import { openConnection } from './connection.ts';
import type { PageConnection, Pushed, Refusal } from './connection.ts';

// The start of a window: its session on the server, which outlives a reload, and its connection. One session belongs to
// one browser tab: a copy of a tab gets a copy of the session.

// sessionStorage keys, which a duplicated tab has too.
const SESSION_KEY = 'st:tab-session';
const TOKEN_KEY = 'st:tab-token';
// The session the tab's page had when it left: its lock may still be held then, by itself.
const LEFT_KEY = 'st:tab-left';
const CHANNEL = 'st-tab-token';

const RETRY_FIRST_MS = 1000;
const RETRY_MAX_MS = 60_000;
// The page is started without the connection after this long.
const CONNECTION_WAIT_MS = 3000;

export type SessionOptions = {
    device: () => string;
    opened: () => void;
    /** Not connected, also before the first time. `retry` tries again at once. */
    lost: (retry: () => void) => void;
    refused: (reason: Refusal) => void;
};

export type Listener = {
    /** The server has a new window for the page and knows nothing about it, nor the page of what changed meanwhile. */
    fresh: () => void;
    receive: (message: Pushed) => void;
};

export type Session = {
    act: PageConnection['act'];
    /** The session that stands for the window. A window found to be a copy of another gets a new one. */
    home: () => string;
    /** Whose data the window shows. */
    account: string;
    /** The session of the tab with messages that was active last, as of the start; null: there was none. */
    lastChat: () => string | null;
    /** The headers of a request for `session`, for what doesn't go over the connection: files. */
    headers: (session?: string) => Record<string, string>;
    /** Returns whether the server has a window for the page already, which `fresh` isn't called for. */
    listen: (listener: Listener) => boolean;
};

type Started = { session: string; chat: string | null; account: string };

function read(key: string): string | null {
    try {
        return sessionStorage.getItem(key);
    } catch {
        return null;
    }
}

function write(key: string, value: string | null) {
    try {
        if (value === null) sessionStorage.removeItem(key);
        else sessionStorage.setItem(key, value);
    } catch {
        // The browser keeps nothing: a reload is a new window.
    }
}

// Missing outside secure contexts, whatever the DOM's types say.
const locks = (): LockManager | undefined => (navigator as { locks?: LockManager }).locks;
const lockOf = (session: string) => `st-session:${session}`;

async function isTaken(session: string): Promise<boolean> {
    const { held = [] } = (await locks()?.query()) ?? {};
    return held.some(({ name }) => name === lockOf(session));
}

const newToken = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, '0')).join('');

/** Resolves once the page can start. Tries until then. */
export async function openSession(options: SessionOptions): Promise<Session> {
    let session = read(SESSION_KEY);
    let started: Started | null = null;
    let token = read(TOKEN_KEY) ?? newToken();
    write(TOKEN_KEY, token);
    let connection: PageConnection | null = null;
    let isReady = false;

    let csrf = '';
    // For the connection's address, where the browser may not send the login with it. The server gives one with each
    // CSRF token, for one use.
    let ticket: string | null = null;
    const login = async () => {
        const response = await fetch('/csrf-token');
        if (!response.ok) return response.status;
        const answer = (await response.json()) as { token: string; ticket?: string };
        csrf = answer.token;
        ticket = answer.ticket ?? null;
        return response.status;
    };

    let wake: (() => void) | null = null;
    const retry = () => {
        wake?.();
        connection?.wake();
    };
    // Repeats `request` until it gives an answer; a number is the status it was refused with.
    const insist = async <T extends object>(request: () => Promise<T | number>): Promise<T> => {
        for (let tries = 0; ; tries++) {
            // oxlint-disable-next-line no-await-in-loop -- one try after the other
            const answer = await request().catch((error: unknown) => {
                console.error('Starting the window failed:', error);
                return 0;
            });
            if (typeof answer === 'object') return answer;
            if (answer === 401 || answer === 403) options.refused('login');
            options.lost(retry);
            // oxlint-disable-next-line no-await-in-loop -- as above
            await new Promise<void>((resolve) => {
                wake = resolve;
                setTimeout(resolve, Math.min(RETRY_FIRST_MS * 2 ** tries, RETRY_MAX_MS));
            });
            wake = null;
        }
    };

    const headers = (of = session ?? 'none') => ({
        'X-CSRF-Token': csrf,
        'X-ST-Session': of,
        'X-ST-Device': options.device(),
    });

    // `from`: the session of the window it is a copy of.
    const start = (body: { session: string | null; from?: string }, hasToken = false) => {
        let isTokenFresh = hasToken;
        return insist(async (): Promise<Started | number> => {
            const status = isTokenFresh ? 200 : await login();
            if (status !== 200) return status;
            isTokenFresh = false;
            const response = await fetch('/api/chats/session/start', {
                method: 'POST',
                headers: { ...headers(), 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            return response.ok ? ((await response.json()) as Started) : response.status;
        });
    };

    let release: (() => void) | null = null;
    const unlock = () => {
        release?.();
        release = null;
    };
    const lock = (name: string) => {
        unlock();
        const until = new Promise<void>((resolve) => {
            release = resolve;
        });
        locks()
            ?.request(lockOf(name), () => until)
            .catch(() => {});
    };

    const take = (answer: Started) => {
        const isSame = answer.session === session;
        started = answer;
        session = answer.session;
        write(SESSION_KEY, session);
        lock(session);
        if (!isSame && isReady) connection?.restart();
    };
    const copy = async (from: string) => {
        take(await start({ session: null, from }));
    };

    // Without locks, tabs that started as copies of each other tell by the token they share: the one there first keeps
    // it and the session.
    let isLeaving = false;
    const leaveShared = async () => {
        if (isLeaving) return;
        isLeaving = true;
        const answer = session === null ? null : await start({ session: null, from: session });
        token = newToken();
        write(TOKEN_KEY, token);
        if (answer !== null) take(answer);
        if (!isReady || answer === null) connection?.restart();
        isLeaving = false;
    };
    const watchShared = () => {
        if (locks() !== undefined) return;
        const channel = new BroadcastChannel(CHANNEL);
        const loaded = Date.now();
        const tie = Math.random();
        const say = (type: 'hello' | 'here') => {
            channel.postMessage({ type, token, loaded, tie });
        };
        type Said = { type: 'hello' | 'here'; token: string; loaded: number; tie: number };
        channel.onmessage = ({ data: other }: MessageEvent<Said>) => {
            if (other.token !== token) return;
            if (other.type === 'hello') say('here');
            if (loaded > other.loaded || (loaded === other.loaded && tie > other.tie)) void leaveShared();
        };
        say('hello');
    };

    const watchLife = () => {
        addEventListener('pagehide', () => {
            write(LEFT_KEY, session);
            unlock();
        });
        // Back from the browser's cache, to a session another tab may have taken since.
        addEventListener('pageshow', ({ persisted }) => {
            if (!persisted || session === null) return;
            const mine = session;
            write(LEFT_KEY, null);
            void isTaken(mine).then((taken) => (taken ? copy(mine) : lock(mine)));
        });
    };

    const listeners = new Set<Listener>();
    let isOpened = false;
    let onOpened = () => {};
    const opened = new Promise<void>((resolve) => {
        onOpened = resolve;
    });

    const connect = (starting: Promise<unknown>) => {
        const usesTickets = ticket !== null;
        connection = openConnection({
            path: '/api/ui/connection',
            async ticket() {
                if (!usesTickets) return null;
                if (ticket === null) await login();
                const mine = ticket;
                ticket = null;
                return mine;
            },
            async hello(renew) {
                await starting;
                if (renew) await login();
                return { csrf, session: session!, tab: token, device: options.device() };
            },
            opened(resumed) {
                isOpened = true;
                if (!resumed) for (const { fresh } of listeners) fresh();
                options.opened();
                onOpened();
            },
            lost: () => options.lost(retry),
            refused: options.refused,
            held: () =>
                void copy(session!).then(() => {
                    if (!isReady) connection?.restart();
                }),
            receive(message) {
                for (const listener of listeners) listener.receive(message);
            },
        });
    };

    options.lost(retry);
    await insist(async () => {
        const status = await login();
        return status === 200 ? {} : status;
    });
    watchShared();
    const stored = session;
    const isReload = stored !== null && read(LEFT_KEY) === stored;
    write(LEFT_KEY, null);
    watchLife();
    const isCopy = stored !== null && !isReload && (await isTaken(stored));
    const starting = isCopy ? copy(stored) : start({ session: stored }, true).then(take);
    connect(starting);
    await starting;
    await Promise.race([opened, new Promise((resolve) => setTimeout(resolve, CONNECTION_WAIT_MS))]);
    isReady = true;
    return {
        act: connection!.act,
        home: () => session!,
        account: started!.account,
        lastChat: () => started!.chat,
        headers,
        listen(listener) {
            listeners.add(listener);
            return isOpened;
        },
    };
}
