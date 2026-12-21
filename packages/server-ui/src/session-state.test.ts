import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import * as v from 'valibot';
import { rootKey } from '@st/protocol';
import type { ActionAnswer, ViewPush } from '@st/protocol';
import { afterEach, expect, test } from 'vite-plus/test';
import { createUi, defineFeature, sessionState } from './index.ts';
import type { SessionStore, User } from './index.ts';

const alice: User = { handle: 'alice', directories: { root: '/users/alice' } };

// In-memory SessionStore keyed by user root and session.
function storeOf(): SessionStore & { kept: Map<string, Record<string, unknown>> } {
    const kept = new Map<string, Record<string, unknown>>();
    const keyOf = (user: User, session: string) => `${user.directories.root}\0${session}`;
    return {
        kept,
        read: async (user, session) => structuredClone(kept.get(keyOf(user, session)) ?? {}),
        write: async (user, session, name, value) => {
            kept.set(keyOf(user, session), { ...kept.get(keyOf(user, session)), [name]: structuredClone(value) });
        },
    };
}

// Server with one feature whose `note` view shows a per-tab session state.
function serve(store: SessionStore) {
    const note = sessionState('note', v.object({ text: v.string() }));
    const feature = defineFeature({
        schemas: { 'note.write': v.object({ text: v.string() }) },
        views: { note: async ({ session }) => ({ text: note.get(session)?.text ?? null }) },
        actions: {
            'note.write': async ({ session }, { text }) => {
                note.set(session, { text });
                return { changed: ['note'] };
            },
        },
        state: note,
        subject: async (user, session) => {
            const stored = await note.stored(user, session);
            return stored === null ? null : { name: stored.text };
        },
    });
    const ui = createUi([feature], { userOf: () => alice, chatOf: async () => null, sessionStore: store });
    const app = express();
    app.use(express.json());
    app.use('/api/ui/action', ui.router);
    const server = app.listen(0);
    servers.push(server);
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const send = async (session: string, type: string, payload: unknown) => {
        const response = await fetch(`${origin}/api/ui/action`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-ST-Session': session },
            body: JSON.stringify({ type, payload }),
        });
        return (await response.json()) as ActionAnswer;
    };
    // The `note` view value after syncing a window for `session`.
    const shown = async (session: string) => {
        const pushes: ViewPush[] = [];
        const connection = ui.connect(alice, session, null, (push) => pushes.push(push));
        connection.attach(session);
        await send(session, 'window.sync', { held: {}, sessions: { [session]: { views: ['note'] } } });
        connection.close();
        const change = pushes.flatMap((push) => push.entities).find((each) => each.k === rootKey(session, 'note'));
        return (change as { v?: { value: { text: string | null } } } | undefined)?.v?.value.text;
    };
    return { ui, send, shown, feature, note };
}

const servers: Server[] = [];
afterEach(() => {
    for (const server of servers.splice(0)) server.close();
});

let next = 0;
const newSession = () => `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`;

test("a tab's state outlives the server's memory of the tab", async () => {
    const store = storeOf();
    const first = serve(store);
    const session = newSession();
    const connection = first.ui.connect(alice, session, null, () => {});
    connection.attach(session);
    expect(await first.send(session, 'note.write', { text: 'kept' })).toMatchObject({ ok: true });
    connection.close();
    expect(first.note.get(session)).toBeNull();
    expect(await first.shown(session)).toBe('kept');

    const restarted = serve(store);
    expect(await restarted.shown(session)).toBe('kept');
    expect(await restarted.shown(newSession())).toBeNull();
});

test('a state stored in another shape is none', async () => {
    const store = storeOf();
    const session = newSession();
    await store.write(alice, session, 'note', { words: 'old' });
    expect(await serve(store).shown(session)).toBeNull();
});

test("a feature's subject reads the state as stored, from any session", async () => {
    const store = storeOf();
    const { send, feature } = serve(store);
    const session = newSession();
    await send(session, 'note.write', { text: 'Rogue' });
    expect(await feature.subject!(alice, session)).toEqual({ name: 'Rogue' });
    expect(await feature.subject!(alice, newSession())).toBeNull();
});

test('two features may not keep states of one name', () => {
    const feature = () =>
        defineFeature({ schemas: {}, views: {}, actions: {}, state: sessionState('same', v.string()) });
    expect(() => createUi([feature(), feature()], { userOf: () => alice, chatOf: async () => null })).toThrow();
});
