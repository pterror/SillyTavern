import * as v from 'valibot';
import { rootKey } from '@st/protocol';
import type { ViewPush } from '@st/protocol';
import { expect, test } from 'vite-plus/test';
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
        schemas: { 'note.write': v.object({ text: v.string(), first: v.optional(v.array(v.string()), []) }) },
        views: { note: async ({ session }) => ({ text: note.get(session)?.text ?? null }) },
        actions: {
            'note.write': async ({ session }, { text, first }) => {
                for (const each of first) {
                    note.set(session, { text: each });
                    await Promise.resolve();
                }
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
    const connect = (session: string, push: (push: ViewPush) => void = () => {}) => {
        const connection = ui.connect(alice, session, null, { push });
        connection.attach(session);
        return connection;
    };
    // The `note` view value after syncing a window for `session`.
    const shown = async (session: string) => {
        const pushes: ViewPush[] = [];
        const connection = connect(session, (push) => pushes.push(push));
        const sessions = { [session]: { views: ['note'] } };
        await connection.act({ session, type: 'window.sync', payload: { held: {}, sessions } });
        connection.close();
        const change = pushes.flatMap((push) => push.entities).find((each) => each.k === rootKey(session, 'note'));
        return (change as { v?: { value: { text: string | null } } } | undefined)?.v?.value.text;
    };
    return { connect, shown, feature, note };
}

let next = 0;
const newSession = () => `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`;

test("a tab's state outlives the server's memory of the tab", async () => {
    const store = storeOf();
    const first = serve(store);
    const session = newSession();
    const connection = first.connect(session);
    const wrote = await connection.act({ session, type: 'note.write', payload: { text: 'kept' } });
    expect(wrote).toMatchObject({ ok: true });
    connection.close();
    expect(first.note.get(session)).toBeNull();
    expect(await first.shown(session)).toBe('kept');

    const restarted = serve(store);
    expect(await restarted.shown(session)).toBe('kept');
    expect(await restarted.shown(newSession())).toBeNull();
});

test('an action that changes a state several times stores it once', async () => {
    const store = storeOf();
    const written: unknown[] = [];
    const write = store.write.bind(store);
    store.write = (user, session, name, value) => {
        written.push(value);
        return write(user, session, name, value);
    };
    const { connect } = serve(store);
    const session = newSession();
    await connect(session).act({ session, type: 'note.write', payload: { text: 'last', first: ['a', 'b'] } });
    expect(written).toEqual([{ text: 'last' }]);
});

test('a state stored in another shape is none', async () => {
    const store = storeOf();
    const session = newSession();
    await store.write(alice, session, 'note', { words: 'old' });
    expect(await serve(store).shown(session)).toBeNull();
});

test("a feature's subject reads the state as stored, from any session", async () => {
    const store = storeOf();
    const { connect, feature } = serve(store);
    const session = newSession();
    await connect(session).act({ session, type: 'note.write', payload: { text: 'Rogue' } });
    expect(await feature.subject!(alice, session)).toEqual({ name: 'Rogue' });
    expect(await feature.subject!(alice, newSession())).toBeNull();
});

test('two features may not keep states of one name', () => {
    const feature = () =>
        defineFeature({ schemas: {}, views: {}, actions: {}, state: sessionState('same', v.string()) });
    expect(() => createUi([feature(), feature()], { userOf: () => alice, chatOf: async () => null })).toThrow();
});
