import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import * as v from 'valibot';
import { Link } from '@st/protocol/link';
import type { FileSink } from '@st/protocol/link';
import { CLOSE, helloFrame, readFrame } from '@st/protocol/wire';
import type { ActionMessage, AnswerMessage, Hello } from '@st/protocol/wire';
import type { ActionAnswer } from '@st/protocol';
import type { Connection, PageEnd, User } from './index.ts';

export type Socket = { send(frame: string | Uint8Array): void; close(code: number): void };

// Who opened a socket.
export type Visitor = {
    user: User;
    // Whether the token in the page's hello belongs to this login.
    csrf(token: string): boolean;
    // Whether the login still holds. Asked before each action and every ALLOWED_EVERY_MS.
    allowed(): Promise<boolean>;
};

// `notice`: sends the page a message that is neither an answer nor a view. `end`: closes the window, e.g. because the
// account is closed.
export type Page = PageEnd & { notice(message: object): void; end(): void };

export type OpenedWindow = { connection: Connection; close(): void };

export type ConnectionsOptions = {
    // Opens the page's window; null if another browser tab has its session.
    open: (visitor: Visitor, hello: Hello, page: Page) => Promise<OpenedWindow | null>;
    // Directory for files arriving with actions.
    uploads: string;
};

export type Connections = {
    // Serves a socket until `closed`.
    accept(visitor: Visitor, socket: Socket): { receive(data: string | Uint8Array): void; closed(code: number): void };
    // Pages connected now.
    count(): number;
    // Closes the connections opened with this CSRF token, e.g. because the login ended.
    closeLogin(token: string): void;
};

const HELLO_WITHIN_MS = 10_000;
const TICK_MS = 5000;
const PING_AFTER_MS = 15_000;
const SILENT_AFTER_MS = 45_000;
const ALLOWED_EVERY_MS = 15_000;
// How long a window whose page lost its connection is kept.
const KEPT_MS = 120_000;
// How much of what isn't a view or a query's answer may wait for a page. Views aren't read while it is slow or away, so
// they don't pile up; a query's answer can be big, and the page waits for it.
const MAX_WAITING_BYTES = 1024 * 1024;
const MAX_MESSAGE_BYTES = 500 * 1024 * 1024;

// Codes a page closes with when it won't come back to its window; 1001: it was closed or left.
const LEAVING = new Set([1000, 1001]);

const UNREADABLE = "The file couldn't be read.";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const count = v.pipe(v.number(), v.safeInteger(), v.minValue(0));
const helloSchema = v.object({
    csrf: v.string(),
    session: v.pipe(v.string(), v.regex(UUID)),
    tab: v.pipe(v.string(), v.regex(/^[0-9A-Za-z_-]{8,64}$/)),
    device: v.nullable(v.pipe(v.string(), v.regex(UUID))),
    resume: v.nullable(v.object({ window: v.string(), got: v.object({ to: count, more: v.array(count) }) })),
});
const actionSchema = v.object({
    id: v.string(),
    again: v.optional(v.literal(true)),
    session: v.string(),
    type: v.string(),
    payload: v.unknown(),
    file: v.optional(v.object({ number: count, name: v.string(), type: v.string(), size: count })),
});

const problem = (error: string): ActionAnswer => ({ ok: false, error, at: null });

// The files a page sends with its actions. Each is written to `directory` as it arrives and removed after `use`.
function arrivingFiles(directory: string) {
    // `there`: its path once all of it arrived, null if it won't.
    type Arriving = { path: string; there: Promise<string | null>; settle: (path: string | null) => void };
    const files = new Map<number, Arriving>();
    let closed = false;
    const remove = (file: string) => {
        void fs.rm(file, { force: true }).catch((error: unknown) => {
            console.error('[ui] cannot remove an upload:', error);
        });
    };
    const fileOf = (number: number): Arriving => {
        let found = files.get(number);
        if (!found) {
            let settle: Arriving['settle'] = () => {};
            const there = new Promise<string | null>((resolve) => (settle = resolve));
            found = { path: path.join(directory, randomUUID()), there, settle };
            files.set(number, found);
        }
        return found;
    };
    return {
        sink(number: number): FileSink {
            const { path: file, settle } = fileOf(number);
            const stream = createWriteStream(file);
            stream.on('error', (error) => {
                console.error('[ui] cannot store an upload:', error);
                settle(null);
            });
            return {
                // The socket may reuse its buffer.
                write: (bytes) => void stream.write(bytes.slice()),
                end() {
                    stream.end(() => {
                        settle(file);
                    });
                },
                drop: () => void stream.destroy(),
                fail() {
                    stream.destroy();
                    settle(null);
                },
            };
        },
        // Runs `act` with the file once all of it is there; null if it won't come.
        async use<T>(number: number, act: (file: string | null) => Promise<T>): Promise<T> {
            const { path: file, there } = fileOf(number);
            const arrived = closed ? null : await there;
            files.delete(number);
            try {
                return await act(arrived);
            } finally {
                remove(file);
            }
        },
        close() {
            closed = true;
            for (const { path: file, settle } of files.values()) {
                settle(null);
                remove(file);
            }
        },
    };
}

type Kept = {
    id: string;
    visitor: Visitor;
    session: string;
    tab: string;
    csrf: string;
    link: Link;
    opened: OpenedWindow;
    socket: Socket | null;
    // When its socket was lost, and when the login was last checked, by `performance.now()`.
    lostAt: number;
    checkedAt: number;
    drop(): void;
};

// The connections of all windows. A window outlives a lost socket for KEPT_MS, so a page that comes back is sent only
// what it missed.
export function createConnections({ open, uploads }: ConnectionsOptions): Connections {
    const windows = new Map<string, Kept>();
    let ticking: ReturnType<typeof setInterval> | null = null;

    const disconnect = (window: Kept, code: number) => {
        const { socket } = window;
        window.socket = null;
        window.lostAt = performance.now();
        window.link.detach();
        socket?.close(code);
    };
    const refuse = (window: Kept, code: number) => {
        disconnect(window, code);
        window.drop();
    };

    const check = async (window: Kept): Promise<boolean> => {
        window.checkedAt = performance.now();
        if (await window.visitor.allowed()) return true;
        refuse(window, CLOSE.login);
        return false;
    };

    const tick = () => {
        const now = performance.now();
        for (const window of windows.values()) {
            if (!window.socket) {
                if (now - window.lostAt > KEPT_MS) window.drop();
                continue;
            }
            if (now - window.link.heardAt > SILENT_AFTER_MS) {
                disconnect(window, CLOSE.silent);
                continue;
            }
            if (now - window.link.spokeAt > PING_AFTER_MS) window.link.ping();
            if (now - window.checkedAt > ALLOWED_EVERY_MS)
                check(window).catch((error: unknown) => {
                    console.error('[ui] cannot check a login:', error);
                });
        }
        if (windows.size === 0 && ticking !== null) {
            clearInterval(ticking);
            ticking = null;
        }
    };

    const start = async (visitor: Visitor, hello: Hello): Promise<Kept | null> => {
        const files = arrivingFiles(uploads);
        let window: Kept | null = null;
        const state = { ended: false };
        const end = (code: number) => {
            state.ended = true;
            if (window) refuse(window, code);
        };
        const push = (message: object, lane: 'answers' | 'notices' | 'queries', confirmed?: () => void) => {
            if (lane !== 'queries' && link.keptBytes('answers') + link.keptBytes('notices') > MAX_WAITING_BYTES) {
                console.warn('[ui] a page is too far behind; it starts over');
                end(CLOSE.slow);
                return;
            }
            link.send(message, { lane, ...(confirmed ? { confirmed } : {}) });
        };

        // Actions start in the order they arrived.
        let turn: Promise<unknown> = Promise.resolve();
        const act = async (here: Kept, { file, again, ...rest }: ActionMessage): Promise<ActionAnswer | null> => {
            const sent = { ...rest, again: again ?? false };
            const { connection } = here.opened;
            const doing = turn.then(async () => {
                if (!(await check(here))) return null;
                if (!file) return { answer: connection.act(sent) };
                const answer = files.use(file.number, async (at) =>
                    at === null ? problem(UNREADABLE) : connection.act({ ...sent, upload: { ...file, path: at } }),
                );
                return { answer };
            });
            turn = doing.catch(() => {});
            return (await doing)?.answer ?? null;
        };
        const take = async (here: Kept, message: ActionMessage) => {
            const { id, type } = message;
            const answer = await act(here, message).catch((error: unknown) => {
                console.error(`[ui] ${type} failed:`, error);
                return problem('internal');
            });
            if (!answer) return;
            const { connection } = here.opened;
            const told = { type: 'answer', id, answer } satisfies AnswerMessage;
            if (connection.isQuery(type)) push(told, 'queries');
            else
                push(told, 'answers', () => {
                    connection.confirmed(id);
                });
        };
        const link = new Link({
            maxMessageBytes: MAX_MESSAGE_BYTES,
            file: (number) => files.sink(number),
            receive(message) {
                if (window) void take(window, v.parse(actionSchema, message) as ActionMessage);
            },
        });

        const page: PageEnd = {
            push: (views) => void link.send(views, { lane: 'views' }),
            room: () => link.room(),
            connected: () => link.attached,
        };
        const opened = await open(visitor, hello, {
            ...page,
            notice: (message) => {
                push(message, 'notices');
            },
            end: () => {
                end(CLOSE.login);
            },
        });
        if (!opened) return null;
        if (state.ended) {
            opened.close();
            throw new Error('the window closed while it was opened');
        }
        const now = performance.now();
        const { session, tab, csrf } = hello;
        const id = randomUUID();
        const drop = () => {
            if (!windows.delete(id)) return;
            link.close();
            files.close();
            opened.close();
        };
        window = { id, visitor, session, tab, csrf, link, opened, socket: null, lostAt: now, checkedAt: now, drop };
        windows.set(id, window);
        ticking ??= setInterval(tick, TICK_MS).unref();
        return window;
    };

    return {
        count: () => [...windows.values()].filter((window) => window.socket).length,
        closeLogin(token) {
            for (const window of windows.values()) if (window.csrf === token) refuse(window, CLOSE.login);
        },
        accept(visitor, socket) {
            let window: Kept | null = null;
            let state: 'waiting' | 'opening' | 'open' | 'closed' = 'waiting';
            const late = setTimeout(() => {
                socket.close(CLOSE.invalid);
            }, HELLO_WITHIN_MS);

            const greet = async (hello: Hello) => {
                const { resume, session, tab } = hello;
                const mine = [...windows.values()].filter(
                    (each) =>
                        each.visitor.user.handle === visitor.user.handle &&
                        each.session === session &&
                        each.tab === tab,
                );
                const found = mine.find((each) => each.id === resume?.window) ?? null;
                // The page these belonged to was reloaded or gave up on them.
                for (const each of mine) if (each !== found && !each.socket) each.drop();
                const next = found ?? (await start(visitor, hello));
                if (!next) {
                    socket.send(helloFrame({ held: true }));
                    socket.close(1000);
                    return;
                }
                if (state === 'closed') {
                    if (!found) next.drop();
                    return;
                }
                if (next.socket) disconnect(next, CLOSE.replaced);
                window = next;
                state = 'open';
                next.socket = socket;
                next.visitor = visitor;
                next.csrf = hello.csrf;
                socket.send(helloFrame({ held: false, window: next.id, resumed: found !== null, got: next.link.got }));
                next.link.attach(socket, found && resume ? resume.got : { to: 0, more: [] });
            };

            const receive = (data: string | Uint8Array) => {
                if (state === 'open') {
                    if (window?.socket === socket) window.link.take(data);
                    return;
                }
                if (state !== 'waiting') throw new Error('unexpected frame');
                clearTimeout(late);
                const frame = readFrame(data);
                const hello = frame.kind === 'hello' ? v.parse(helloSchema, frame.value) : null;
                if (!hello) throw new Error('no hello');
                if (!visitor.csrf(hello.csrf)) {
                    state = 'closed';
                    socket.close(CLOSE.login);
                    return;
                }
                state = 'opening';
                greet(hello).catch((error: unknown) => {
                    console.error('[ui] cannot open a window:', error);
                    socket.close(1011);
                });
            };

            return {
                receive(data) {
                    try {
                        receive(data);
                    } catch (error) {
                        console.warn('[ui] invalid message from a page:', error);
                        if (window?.socket === socket) refuse(window, CLOSE.invalid);
                        else socket.close(CLOSE.invalid);
                    }
                },
                closed(code) {
                    clearTimeout(late);
                    state = 'closed';
                    if (window?.socket !== socket) return;
                    window.socket = null;
                    window.lostAt = performance.now();
                    window.link.detach();
                    if (LEAVING.has(code)) window.drop();
                },
            };
        },
    };
}
