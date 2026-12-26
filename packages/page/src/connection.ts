import { VIEW_ACTIONS } from '@st/protocol';
import type { ActionAnswer, ViewPush } from '@st/protocol';
import { Link } from '@st/protocol/link';
import { CLOSE, CLOSE_RETURNING, helloFrame, readFrame } from '@st/protocol/wire';
import type { ActionMessage, AnswerMessage, Hello, Welcome } from '@st/protocol/wire';
import type { ActionId } from './app-api.ts';

// Why the server can't be reached this way while normal requests work. `login`: not logged in. `upgrade`: something
// in between doesn't pass WebSocket connections on. `host`: something in between changes the address the page was
// opened with, so the server can't tell that the page is its own.
export type Refusal = 'login' | 'upgrade' | 'host';

// Any message but answers: view pushes, and notices for the old page (an object with its own `type`, or none).
export type Pushed = ViewPush | { type?: string };

export type ConnectionOptions = {
    // Path of the connection on the page's server.
    path: string;
    // The value a new socket's address needs, if the browser may not send the login with it; else null.
    ticket: () => Promise<string | null>;
    // `renew`: the server didn't take the last CSRF token.
    hello: (renew: boolean) => Promise<Omit<Hello, 'resume'>>;
    // Connected. If not `resumed`, the server knows nothing about the page; a `window.sync` sent from here reaches it
    // before the actions that were waiting.
    opened: (resumed: boolean) => void;
    lost: () => void;
    refused: (reason: Refusal) => void;
    // Another browser tab has the session. Nothing more happens until `restart`.
    held: () => void;
    receive: (message: Pushed) => void;
};

export type PageConnection = {
    // Resolves with the server's answer, however long it takes to reach it. An action is done at most once.
    act(session: string, type: string, payload: unknown, file?: File, as?: ActionId): Promise<ActionAnswer>;
    // Starts over as a new window, for a changed session.
    restart(): void;
    // Checks the connection now, e.g. because the page was away.
    wake(): void;
    close(): void;
};

type Pending = {
    message: Omit<ActionMessage, 'file' | 'again'>;
    // Whether it may have been sent by an earlier page.
    again: boolean;
    file: File | undefined;
    answer: Promise<ActionAnswer>;
    answered: (answer: ActionAnswer) => void;
};

const OPEN_WITHIN_MS = 10_000;
// The server sends something at least every 15 s.
const SILENT_AFTER_MS = 25_000;
const AWAKE_WITHIN_MS = 3000;
const TICK_MS = 5000;
const RETRY_FIRST_MS = 1000;
const RETRY_MAX_MS = 30_000;
// A connection that lasted this long was a good one, so losing it is retried at once.
const GOOD_AFTER_MS = 5000;

// `crypto.randomUUID` exists only in secure contexts; plain HTTP on a LAN address lacks it.
function uuid(): string {
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6]! & 0x0f) | 0x40;
    b[8] = (b[8]! & 0x3f) | 0x80;
    const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

// The page's one connection to the server. Replaces its socket whenever that is lost or silent.
export function openConnection(options: ConnectionOptions): PageConnection {
    const pending = new Map<string, Pending>();
    let window_: { id: string; link: Link } | null = null;
    let socket: WebSocket | null = null;
    // Of `socket`: false until the server's welcome.
    let welcomed = false;
    let welcomedAt = 0;
    let running = true;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let failures = 0;
    let renew = false;
    // Numbers the attempts; one that isn't the newest anymore ends.
    let newest = 0;

    const send = (link: Link, { message, file, again }: Pending) => {
        const sent: ActionMessage = { ...message, ...(again ? { again: true } : {}) };
        if (file) {
            const read = async (start: number, end: number) =>
                new Uint8Array(await file.slice(start, end).arrayBuffer());
            const number = link.sendFile({ size: file.size, read }, { lane: 'files' });
            sent.file = { number, name: file.name, type: file.type, size: file.size };
        }
        link.send(sent, { lane: message.session });
    };

    const settle = (id: string, answer: ActionAnswer) => {
        const found = pending.get(id);
        pending.delete(id);
        found?.answered(answer);
    };

    const receive = (message: unknown) => {
        const { type } = message as { type?: string };
        if (type === 'answer') {
            const { id, answer } = message as AnswerMessage;
            settle(id, answer);
        } else options.receive(message as Pushed);
    };

    const begin = (opened: WebSocket, welcome: Extract<Welcome, { held: false }>, got: Hello['resume']) => {
        welcomed = true;
        welcomedAt = performance.now();
        renew = false;
        const carrier = {
            send: (frame: string | Uint8Array) => {
                opened.send(frame as Uint8Array<ArrayBuffer>);
            },
        };
        if (window_ && welcome.resumed && got) {
            window_.link.attach(carrier, welcome.got);
            options.opened(true);
            return;
        }
        window_?.link.close();
        const link = new Link({ receive });
        window_ = { id: welcome.window, link };
        link.attach(carrier, welcome.got);
        const waiting = [...pending];
        for (const [id, { message }] of waiting) if (VIEW_ACTIONS.has(message.type)) settle(id, { ok: true, at: null });
        options.opened(false);
        for (const [id, each] of waiting) if (pending.has(id)) send(link, { ...each, again: true });
    };

    // Finds out why sockets are refused, if normal requests work.
    const ask = async () => {
        const address = `${options.path}?origin=${encodeURIComponent(location.origin)}`;
        const response = await fetch(address, { cache: 'no-store' }).catch(() => null);
        if (response?.status === 401 || response?.status === 403) return 'login';
        if (response?.status !== 426) return null;
        const { origin } = (await response.json().catch(() => ({}))) as { origin?: unknown };
        if (origin === false) return 'host';
        // A single failure may be a passing one.
        return failures > 1 ? 'upgrade' : null;
    };

    const lose = (code: number) => {
        const good = welcomed && performance.now() - welcomedAt > GOOD_AFTER_MS;
        const refused = !welcomed;
        socket = null;
        welcomed = false;
        window_?.link.detach();
        if (!running) return;
        options.lost();
        failures = good ? 0 : failures + 1;
        if (code === CLOSE.login) {
            if (renew) options.refused('login');
            renew = true;
        } else if (refused) {
            const asked = newest;
            void ask().then((reason) => {
                if (reason !== null && asked === newest && running) options.refused(reason);
            });
        }
        const delay = failures === 0 ? 0 : Math.min(RETRY_FIRST_MS * 2 ** (failures - 1), RETRY_MAX_MS);
        retry = setTimeout(attempt, delay);
    };

    const leave = (code: number) => {
        const left = socket;
        if (!left) return;
        lose(code);
        left.close(code);
    };

    const attempt = () => {
        if (retry !== null) clearTimeout(retry);
        retry = null;
        const mine = ++newest;
        const current = () => mine === newest && running;
        const hello = options.hello(renew);
        hello.catch(() => {});
        options.ticket().then(
            (ticket) => {
                if (current()) connect(hello, ticket);
            },
            () => {
                if (current()) lose(1006);
            },
        );
    };

    const connect = (hello: ReturnType<ConnectionOptions['hello']>, ticket: string | null) => {
        const address = new URL(options.path, location.href);
        address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
        if (ticket !== null) address.searchParams.set('ticket', ticket);
        const opening = new WebSocket(address);
        socket = opening;
        opening.binaryType = 'arraybuffer';
        const late = setTimeout(() => {
            if (socket === opening) leave(CLOSE_RETURNING);
        }, OPEN_WITHIN_MS);
        let resume: Hello['resume'] = null;
        opening.onopen = () => {
            hello.then(
                (fields) => {
                    if (socket !== opening) return;
                    resume = window_ && { window: window_.id, got: window_.link.got };
                    opening.send(helloFrame({ ...fields, resume }));
                },
                () => {
                    if (socket === opening) leave(1000);
                },
            );
        };
        opening.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
            if (socket !== opening) return;
            const frame = typeof data === 'string' ? data : new Uint8Array(data);
            try {
                if (welcomed) {
                    window_?.link.take(frame);
                    return;
                }
                clearTimeout(late);
                const first = readFrame(frame);
                if (first.kind !== 'hello') throw new Error('no welcome');
                const welcome = first.value as Welcome;
                if (!welcome.held) {
                    begin(opening, welcome, resume);
                    return;
                }
                stop();
                options.held();
            } catch (error) {
                console.error('[connection] invalid message from the server:', error);
                forget();
                leave(1000);
            }
        };
        opening.onclose = ({ code }) => {
            clearTimeout(late);
            if (socket === opening) lose(code);
        };
    };

    const forget = () => {
        window_?.link.close();
        window_ = null;
    };

    const stop = () => {
        running = false;
        newest++;
        if (retry !== null) clearTimeout(retry);
        retry = null;
        const left = socket;
        socket = null;
        welcomed = false;
        forget();
        left?.close(1000);
    };

    const wake = () => {
        if (!running) return;
        if (retry !== null) {
            attempt();
            return;
        }
        const asked = window_?.link;
        const on = socket;
        if (!asked || !on || !welcomed) return;
        const from = performance.now();
        asked.ping();
        setTimeout(() => {
            if (socket === on && asked.heardAt < from) leave(CLOSE_RETURNING);
        }, AWAKE_WITHIN_MS);
    };

    // `performance.now()` may stand still while the device sleeps; `Date.now()` doesn't.
    let ticked = Date.now();
    const ticks = setInterval(() => {
        const slept = Date.now() - ticked > TICK_MS + SILENT_AFTER_MS;
        ticked = Date.now();
        if (slept) wake();
        else if (socket && welcomed && window_ && performance.now() - window_.link.heardAt > SILENT_AFTER_MS)
            leave(CLOSE_RETURNING);
    }, TICK_MS);

    const shown = () => {
        if (document.visibilityState === 'visible') wake();
    };
    const network = (navigator as Navigator & { connection?: EventTarget }).connection;
    document.addEventListener('visibilitychange', shown);
    addEventListener('online', wake);
    addEventListener('pageshow', wake);
    network?.addEventListener('change', wake);

    attempt();
    return {
        act(session, type, payload, file, as) {
            const id = as?.id ?? uuid();
            const same = pending.get(id);
            if (same) return same.answer;
            let answered!: (answer: ActionAnswer) => void;
            const answer = new Promise<ActionAnswer>((resolve) => {
                answered = resolve;
            });
            const each = { message: { id, session, type, payload }, again: as?.again ?? false, file, answer, answered };
            pending.set(id, each);
            if (window_) send(window_.link, each);
            return answer;
        },
        restart() {
            stop();
            running = true;
            failures = 0;
            attempt();
        },
        wake,
        close() {
            stop();
            clearInterval(ticks);
            document.removeEventListener('visibilitychange', shown);
            removeEventListener('online', wake);
            removeEventListener('pageshow', wake);
            network?.removeEventListener('change', wake);
        },
    };
}
