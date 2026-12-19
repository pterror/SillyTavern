import { test, expect, beforeAll, afterAll } from 'bun:test';
import http from 'node:http';
import path from 'node:path';

/** @type {import('node:http').Server} */
let server;
let baseUrl;
/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').convertedUser>>} */
let user;
let previousDataRoot;
const originalCwd = process.cwd();

beforeAll(async () => {

    user = await (await import('./converted-user.fixture.js')).convertedUser('st-greeting-first-message-test-');
    previousDataRoot = globalThis.DATA_ROOT;
    globalThis.DATA_ROOT = user.dataRoot;

    const { router } = await import('../src/endpoints/characters.js');
    process.chdir(path.resolve(originalCwd, '..'));
    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/characters', router);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    process.chdir(originalCwd);
    globalThis.DATA_ROOT = previousDataRoot;
    await user.close();
});

/**
 * @param {string} route
 * @param {object} body
 * @param {string} session
 */
async function post(route, body, session) {
    const response = await fetch(`${baseUrl}/api/characters/${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ST-Session': session },
        body: JSON.stringify(body),
    });
    const greetingModel = await response.json().catch(() => null);
    if (greetingModel?.delta) {
        expect(greetingModel.greetings).toBeUndefined();
        expect(greetingModel.ids).toBeUndefined();
        expect(greetingModel.hashes).toBeUndefined();
        expect(typeof greetingModel.base_revision).toBe('string');
        expect(typeof greetingModel.revision).toBe('string');
        // A delta response omits greetings, ids and hashes; merge in greetings/get so callers see the full model.
        const snapshot = await post('greetings/get', { avatar_url: body.avatar_url }, session);
        return { status: response.status, body: { ...greetingModel, ...snapshot.body } };
    }
    return { status: response.status, body: greetingModel };
}

/**
 * @param {string} query
 */
async function openStream(query) {
    const request = http.get(`${baseUrl}/api/characters/changes/stream${query}`);
    /** @type {import('node:http').IncomingMessage} */
    const response = await new Promise((resolve, reject) => {
        request.once('response', resolve);
        request.once('error', reject);
    });
    response.setEncoding('utf8');
    const frames = [];
    let buffered = '';
    response.on('data', chunk => {
        buffered += chunk;
        const events = buffered.split('\n\n');
        buffered = events.pop() ?? '';
        for (const event of events) {
            if (event.startsWith('data: ')) frames.push(JSON.parse(event.slice('data: '.length)));
        }
    });
    return { frames, close: () => request.destroy() };
}

/**
 * @param {any[]} frames
 * @param {(frame: any) => boolean} match
 */
async function frameArrives(frames, match, within = 4000) {
    for (let waited = 0; waited < within; waited += 50) {
        if (frames.some(match)) return true;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    return false;
}

const displayedText = (/** @type {any} */ greetingModel) => greetingModel.first_message?.mes;

test('greetings/add: returns first_message and pushes first-message-state to other sessions', async () => {
    const stream = await openStream('?token=greetingtab01&session=0190a1b2-0000-7000-8000-0000000000c3');
    try {
        expect(await frameArrives(stream.frames, f => f?.type === 'session')).toBe(true);
        const session = stream.frames.find(f => f?.type === 'session').session;
        expect((await post('create', { ch_name: 'Greeter', first_mes: '', file_name: 'Greeter' }, session)).status).toBe(200);
        const { chats, people } = user.store;
        const [tree] = await people.trees([{ avatar: 'Greeter.png' }]);
        await chats.chooseCardGreeting({ tree, greeting: null, actor: { user: user.user.profile.handle, session } });

        const added = await post('greetings/add', { avatar_url: 'Greeter.png', position: 0, expected_length: 0, text: 'Hi' }, session);
        expect(added.status).toBe(200);
        expect(added.body.default_position).toBe(0);
        expect(added.body.first_message).toMatchObject({ node_id: null, sibling_index: 0, sibling_count: 1 });
        expect(displayedText(added.body)).toBe('Hi');

        const isFirstMessageState = (/** @type {any} */ f) => f?.type === 'first-message-state' && f.first_message?.sibling_count === 2;
        const other = '0190a1b2-0000-7000-8000-0000000000cd';
        expect((await post('greetings/add', { avatar_url: 'Greeter.png', append: true, text: 'Yo' }, other)).status).toBe(200);
        expect(await frameArrives(stream.frames, isFirstMessageState)).toBe(true);
        const pushed = stream.frames.find(isFirstMessageState);
        expect(pushed.avatar).toBe('Greeter.png');
        expect(displayedText(pushed)).toBe('Hi');
    } finally {
        stream.close();
    }
});

test('chooseCardGreeting: first_message follows the chosen greeting through own edit and delete', async () => {
    const session = '0190a1b2-0000-7000-8000-0000000000ef';
    expect((await post('create', { ch_name: 'Chooser', first_mes: 'Hi', file_name: 'Chooser' }, session)).status).toBe(200);
    const yo = await post('greetings/add', { avatar_url: 'Chooser.png', append: true, text: 'Yo' }, session);
    const hey = await post('greetings/add', { avatar_url: 'Chooser.png', append: true, text: 'Hey' }, session);
    expect(hey.body.greetings).toEqual(['Hi', 'Yo', 'Hey']);
    const { chats, people } = user.store;
    const [tree] = await people.trees([{ avatar: 'Chooser.png' }]);
    const { greetings } = await user.store.lib.greetingModel('Chooser.png');
    await chats.chooseCardGreeting({ tree, greeting: { card: tree, id: greetings[2].id }, actor: { user: user.user.profile.handle, session } });

    const deleted = await post('greetings/delete', { avatar_url: 'Chooser.png', greeting_id: yo.body.ids[0], expected_hash: yo.body.hashes[0] }, session);
    expect(deleted.body.greetings).toEqual(['Yo', 'Hey']);
    expect(displayedText(deleted.body)).toBe('Hey');

    const edited = await post('greetings/edit', { avatar_url: 'Chooser.png', greeting_id: deleted.body.ids[1], expected_hash: deleted.body.hashes[1], text: 'Hey there' }, session);
    expect(edited.body.edit).toMatchObject({ id: deleted.body.ids[1], text: 'Hey there' });
    expect(edited.body.greetings).toBeUndefined();
    expect(displayedText(await firstMessageOf('Chooser.png', session))).toBe('Hey there');

    const gone = await post('greetings/delete', { avatar_url: 'Chooser.png', greeting_id: edited.body.edit.id, expected_hash: edited.body.edit.hash }, session);
    expect(gone.body.greetings).toEqual(['Yo']);
    expect(displayedText(gone.body)).toBe('Yo');
});

test('chooseCardGreeting: first_message follows the chosen greeting through another actor\'s changeGreetings', async () => {
    const mine = '0190a1b2-0000-7000-8000-0000000000e1';
    const theirs = { user: user.user.profile.handle, session: '0190a1b2-0000-7000-8000-0000000000e2' };
    expect((await post('create', { ch_name: 'Shared', first_mes: 'One', file_name: 'Shared' }, mine)).status).toBe(200);
    await post('greetings/add', { avatar_url: 'Shared.png', append: true, text: 'Two' }, mine);
    await post('greetings/add', { avatar_url: 'Shared.png', append: true, text: 'Three' }, mine);
    const { chats, people, lib } = user.store;
    const { changeGreetings } = await import('../src/endpoints/characters.js');
    const { hashGreetingText } = await import('../src/greeting-ops.js');
    const [tree] = await people.trees([{ avatar: 'Shared.png' }]);
    const before = await lib.greetingModel('Shared.png');
    await chats.chooseCardGreeting({ tree, greeting: { card: tree, id: before.greetings[2].id }, epoch: before.defaultEpoch, actor: { user: theirs.user, session: mine } });
    const elsewhere = (/** @type {any} */ change) => changeGreetings({ directories: user.directories, store: user.store, actor: theirs, avatar: 'Shared.png', change });
    const mineNow = async () => {
        const { firstMessageState } = await import('../src/first-message-state.js');
        return displayedText(await firstMessageState({ store: user.store, tree, actor: { user: theirs.user, session: mine }, avatar: 'Shared.png' }));
    };

    const [one, two, three] = before.greetings.map(g => g.id);
    const zero = (await elsewhere({ op: 'add', text: 'Zero', position: 0, expectedLength: 3 })).result.id;
    await elsewhere({ op: 'move', id: three, hash: hashGreetingText('Three'), side: 'before', target: zero, targetHash: hashGreetingText('Zero') });
    await elsewhere({ op: 'delete', id: one, hash: hashGreetingText('One') });
    expect((await lib.greetingModel('Shared.png')).greetings.map(g => g.text)).toEqual(['Three', 'Zero', 'Two']);
    expect(await mineNow()).toBe('Three');

    await elsewhere({ op: 'default', id: two, hash: hashGreetingText('Two') });
    expect(await mineNow()).toBe('Two');
});

test('greetings/edit, greetings/delete: keep a stored first message as a swipe', async () => {
    const session = '0190a1b2-0000-7000-8000-0000000000f1';
    expect((await post('create', { ch_name: 'Teller', first_mes: 'Once', file_name: 'Teller' }, session)).status).toBe(200);
    const { chats, people } = user.store;
    const [tree] = await people.trees([{ avatar: 'Teller.png' }]);
    const { storedForm } = await import('../src/chat-engine.js');
    await chats.appendMessages({
        tree, treeSpeaker: null, after: null,
        contents: [storedForm({ name: 'Teller', is_user: false, mes: 'Once', extra: { greeting_id: 0 }, send_date: Date.now() }), storedForm({ name: 'You', is_user: true, mes: 'go on', extra: {}, send_date: Date.now() })],
        actor: { user: user.user.profile.handle, session },
    });
    const card = await post('greetings/add', { avatar_url: 'Teller.png', append: true, text: 'Twice' }, session);
    expect(card.body.first_message).toMatchObject({ mes: 'Once', sibling_index: 0, sibling_count: 2 });

    const edited = await post('greetings/edit', { avatar_url: 'Teller.png', greeting_id: card.body.ids[0], expected_hash: card.body.hashes[0], text: 'Once upon a time' }, session);
    const afterEdit = await openingsOf('Teller.png', session);
    expect(afterEdit.swipes.map((/** @type {any} */ a) => a.mes)).toEqual(['Once', 'Once upon a time', 'Twice']);
    expect(afterEdit.stored).toBe(1);
    expect(edited.body.first_message).toBeUndefined();

    const deleted = await post('greetings/delete', { avatar_url: 'Teller.png', greeting_id: edited.body.edit.id, expected_hash: edited.body.edit.hash }, session);
    expect((await openingsOf('Teller.png', session)).swipes.map((/** @type {any} */ a) => a.mes)).toEqual(['Twice', 'Once']);
    expect(displayedText(deleted.body)).toBe('Once');
});

test('firstMessageSwipes: a stored first message with a greeting\'s text replaces that greeting', async () => {
    const session = '0190a1b2-0000-7000-8000-0000000000f3';
    expect((await post('create', { ch_name: 'Twins', first_mes: 'Zero', file_name: 'Twins' }, session)).status).toBe(200);
    await post('greetings/add', { avatar_url: 'Twins.png', append: true, text: 'One' }, session);
    const two = await post('greetings/add', { avatar_url: 'Twins.png', append: true, text: 'Two' }, session);
    const { chats, people, lib } = user.store;
    const [tree] = await people.trees([{ avatar: 'Twins.png' }]);
    const { storedForm } = await import('../src/chat-engine.js');
    const before = await lib.greetingModel('Twins.png');
    await chats.appendMessages({
        tree, treeSpeaker: null, after: null,
        contents: [storedForm({ name: 'You', is_user: true, mes: 'Shared', extra: { greeting_id: before.greetings[0].id }, send_date: Date.now() })],
        actor: { user: user.user.profile.handle, session },
    });
    const edited = await post('greetings/edit', { avatar_url: 'Twins.png', greeting_id: two.body.ids[2], expected_hash: two.body.hashes[2], text: 'Shared' }, session);
    expect(edited.body.greeting_edit.owner).toEqual({ avatar_url: 'Twins.png' });
    const texts = (await openingsOf('Twins.png', session)).swipes.map((/** @type {any} */ a) => [a.mes, a.node_id !== null]);
    expect(texts).toEqual([['Shared', true], ['Zero', false], ['One', false], ['Shared', false]]);

    const mine = await chats.appendMessages({
        tree, treeSpeaker: null, after: null,
        contents: [storedForm({ name: 'You', is_user: true, mes: 'One', extra: {}, send_date: Date.now() })],
        actor: { user: user.user.profile.handle, session },
    });
    expect(mine.ok).toBe(true);
    const now = await openingsOf('Twins.png', session);
    expect(now.swipes.map((/** @type {any} */ a) => [a.mes, a.node_id !== null])).toEqual([['Shared', true], ['Zero', false], ['One', true], ['Shared', false]]);
});

test('greetings/add, greetings/edit: 409 with same_id for another greeting\'s exact text', async () => {
    const session = '0190a1b2-0000-7000-8000-0000000000f5';
    expect((await post('create', { ch_name: 'Echo', first_mes: 'Hello', file_name: 'Echo' }, session)).status).toBe(200);
    const two = await post('greetings/add', { avatar_url: 'Echo.png', append: true, text: 'Bye' }, session);
    const added = await post('greetings/add', { avatar_url: 'Echo.png', append: true, text: 'Hello' }, session);
    expect(added).toEqual({ status: 409, body: { ok: false, reason: 'same as greeting 1', same_position: 0, same_id: two.body.ids[0] } });
    const edited = await post('greetings/edit', { avatar_url: 'Echo.png', greeting_id: two.body.ids[1], expected_hash: two.body.hashes[1], text: 'Hello' }, session);
    expect(edited.body).toMatchObject({ ok: false, same_id: two.body.ids[0] });
    expect(edited.body.same_position).toBeUndefined();
    expect(edited.body.revision).toMatch(/^\d+$/);
    expect((await user.store.lib.greetingModel('Echo.png')).greetings.map(g => g.text)).toEqual(['Hello', 'Bye']);
    expect((await post('greetings/add', { avatar_url: 'Echo.png', append: true, text: 'Hello ' }, session)).status).toBe(200);
});

test('useCardGreeting: lands on the stored first message with the greeting\'s text, else sets cardChoice', async () => {
    const session = '0190a1b2-0000-7000-8000-0000000000f7';
    const actor = { user: user.user.profile.handle, session };
    expect((await post('create', { ch_name: 'User', first_mes: 'Alpha', file_name: 'UseIt' }, session)).status).toBe(200);
    await post('greetings/add', { avatar_url: 'UseIt.png', append: true, text: 'Beta' }, session);
    const { chats, people } = user.store;
    const { storedForm } = await import('../src/chat-engine.js');
    const { cardGreetingsOf } = await import('../src/first-message-state.js');
    const [tree] = await people.trees([{ avatar: 'UseIt.png' }]);
    const written = await chats.appendMessages({
        tree, treeSpeaker: null, after: null,
        contents: [storedForm({ name: 'User', is_user: false, mes: 'Beta', extra: {}, send_date: Date.now() }), storedForm({ name: 'You', is_user: true, mes: 'reply', extra: {}, send_date: Date.now() })],
        actor,
    });
    const card = await cardGreetingsOf(user.store, 'UseIt.png');

    expect(await chats.useCardGreeting({ tree, greeting: { card: tree, id: card.ids[0] }, actor })).toEqual({ ok: true });
    expect(await chats.landingOf(tree, actor)).toBeNull();
    expect(await chats.cardChoice((await chats.knownActorIds(actor)).session, tree)).toEqual({ card: tree, id: card.ids[0], epoch: (await user.store.lib.greetingModel('UseIt.png')).defaultEpoch });

    expect(await chats.useCardGreeting({ tree, greeting: { card: tree, id: card.ids[1] }, actor })).toEqual({ ok: true });
    expect(await chats.landingOf(tree, actor)).toBe(written.node_ids[1]);

    expect(await chats.useCardGreeting({ tree, greeting: { card: tree, id: 99 }, actor })).toEqual({ ok: false, reason: 'no such greeting' });
});

test('firstMessageSwipes: greeting is set while the swipe text matches the card greeting', async () => {
    const session = '0190a1b2-0000-7000-8000-0000000000f8';
    const actor = { user: user.user.profile.handle, session };
    expect((await post('create', { ch_name: 'Linked', first_mes: 'Start', file_name: 'Linked' }, session)).status).toBe(200);
    const { chats, people } = user.store;
    const { storedForm } = await import('../src/chat-engine.js');
    const { hashGreetingText } = await import('../src/greeting-ops.js');
    const [tree] = await people.trees([{ avatar: 'Linked.png' }]);
    await chats.appendMessages({ tree, treeSpeaker: null, after: null, contents: [storedForm({ name: 'Linked', is_user: false, mes: 'Start', extra: {}, send_date: Date.now() })], actor });
    const [start] = (await user.store.lib.greetingModel('Linked.png')).greetings;
    const added = await post('greetings/add', { avatar_url: 'Linked.png', append: true, text: 'Later' }, session);
    const later = (await user.store.lib.greetingModel('Linked.png')).greetings[1];
    expect((await openingsOf('Linked.png', session)).swipes.map((/** @type {any} */ a) => [a.mes, a.greeting])).toEqual([
        ['Start', { id: start.id, hash: hashGreetingText('Start'), avatar: 'Linked.png' }],
        ['Later', { id: later.id, hash: hashGreetingText('Later'), avatar: 'Linked.png' }],
    ]);
    const edited = await post('greetings/edit', { avatar_url: 'Linked.png', greeting_id: added.body.ids[0], expected_hash: added.body.hashes[0], text: 'Start again' }, session);
    expect(edited.body.first_message).toBeUndefined();
    expect((await openingsOf('Linked.png', session)).swipes.map((/** @type {any} */ a) => [a.mes, a.greeting])).toEqual([
        ['Start', null],
        ['Start again', { id: start.id, hash: hashGreetingText('Start again'), avatar: 'Linked.png' }],
        ['Later', { id: later.id, hash: hashGreetingText('Later'), avatar: 'Linked.png' }],
    ]);
});

/** @param {string} avatar @param {string} session */
async function firstMessageOf(avatar, session) {
    const { firstMessageState } = await import('../src/first-message-state.js');
    const [tree] = await user.store.people.trees([{ avatar }]);
    return firstMessageState({ store: user.store, tree, actor: { user: user.user.profile.handle, session } });
}

/** @param {string} avatar @param {string} session */
async function openingsOf(avatar, session) {
    const [tree] = await user.store.people.trees([{ avatar }]);
    return user.store.chats.firstMessageSwipes({ tree, actor: { user: user.user.profile.handle, session }, range: { offset: 0, limit: 100 } });
}
