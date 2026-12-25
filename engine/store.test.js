import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { afterAll, test } from 'bun:test';

import { openReading } from './reads.js';
import { dropRepairData } from '../tests/util/damage.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';
import { testEngine } from '../tests/util/test-engines.js';

const tmp = fs.mkdtempSync(path.join(testTmpdir(), 'st-engine-store-test-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const engine = testEngine();

/** The message has no speaker. */
const NOBODY = 1 << 18;
/** @param {bigint} entity */
const history = entity => ({ kind: 'entityCreate', entity, type: 1, key: `h${entity}`, added: 0 });

const message = {
    kind: 'messageAppend', id: 10n, parent: 9n, owner: 3n, speaker: 4n, time: 1_700_000_000_123,
    text: 'héllo \ud800 lone 😀', flags: 1, session: 7n, user: 1n, sendKey: Buffer.alloc(16, 7),
};
const samples = [
    { kind: 'keyMap', session: 7n, key: Buffer.from('0190a1b2-0000-7000-8000-000000000000') },
    { kind: 'keyMap', user: 1n, key: Buffer.from('default-user') },
    history(3n),
    { kind: 'fav', entity: 2n ** 40n, fav: true },
    { kind: 'fav', entity: 5n, fav: false },
    { kind: 'tagAssign', entity: 5n, tag: 9n, assigned: true },
    { kind: 'messageAppend', id: 9n, owner: 3n, name: 'Narrator', time: -5, text: '', flags: NOBODY, user: 1n },
    message,
    { kind: 'pointerMove', session: 7n, user: 1n, target: 10n },
    { kind: 'forkSelection', message: 9n, reply: 10n, session: 7n, user: 1n },
    { kind: 'textValue', message: 10n, field: 1, text: 'edited' },
    { kind: 'jsonValue', message: 10n, field: 'extra.api', json: '"openai"' },
    { kind: 'positionCreate', id: 8n, mode: 1, session: 7n, user: 1n, pointer: 10n },
    { kind: 'positionRoot', id: 12n, mode: 2, session: 7n, user: 1n, tree: 3n, time: 1_700_000_000_000 },
    { kind: 'textValue', entity: 5n, field: 2, text: 'a description '.repeat(20) },
    { kind: 'textEdit', entity: 5n, field: 2, offset: 10, removed: 4, text: 'word', basis: null },
    { kind: 'textValue', entity: 5n, field: 'my-extension/key', text: 'x'.repeat(40_000) },
    { kind: 'textValue', entity: 6n, field: 3, text: 'lone \udc00 high \ud800 pair 😀 '.repeat(100) },
];

/**
 * What the log gives back of `record`: not `basis`, which it only checks at commit, and U+FFFD for lone surrogates.
 * @param {Record<string, unknown>} record
 */
function logged({ basis, ...record }) {
    return typeof record.text === 'string' ? { ...record, text: record.text.toWellFormed() } : record;
}

/** @param {string} dir */
function logFiles(dir) {
    return fs.readdirSync(dir).filter(f => f.startsWith('log-')).sort();
}

test('reads records back by position and in the feed', async () => {
    const dir = path.join(tmp, 'roundtrip');
    const log = await engine.Store.open(dir);
    const positions = await log.commit(samples);
    assert.equal(positions.length, samples.length);
    for (const [i, p] of positions.entries()) {
        assert.equal(typeof p, 'bigint');
        assert.deepEqual(await log.read(p), { ...logged(samples[i]), position: p });
    }
    const page = await log.feed(0n, 100);
    assert.deepEqual(page.records, samples.map((s, i) => ({ ...logged(s), position: positions[i] })));
    assert.equal(page.next, log.durableEnd());
    await log.close();
    const reopened = await engine.Store.open(dir);
    assert.deepEqual((await reopened.feed(0n, 100)).records.length, samples.length);
    await reopened.close();
});

test('keeps derived values through commits and reopen', async () => {
    const dir = path.join(tmp, 'derived');
    let store = await engine.Store.open(dir);
    await store.ready();
    assert.equal(await store.fav(1n), null);
    const [favAt] = await store.commit([{ kind: 'fav', entity: 1n, fav: true }]);
    assert.equal(await store.fav(1n), true);
    assert.equal(await store.version(1n), favAt);
    const text = 'héllo \ud800 wörld '.repeat(10);
    await store.commit([{ kind: 'textValue', entity: 1n, field: 'ext/key', text }]);
    const [editAt] = await store.commit([{ kind: 'textEdit', entity: 1n, field: 'ext/key', offset: 0, removed: 6, text: 'bye', basis: await store.version(1n) }]);
    assert.equal((await store.read(editAt)).kind, 'textEdit');
    const edited = 'bye' + text.toWellFormed().slice(5);
    assert.equal(await store.text(1n, 'ext/key'), edited);
    assert.equal(await store.version(1), editAt);
    const end = store.durableEnd();
    await assert.rejects(store.commit([{ kind: 'textEdit', entity: 1n, field: 'ext/key', offset: 1000, removed: 0, text: 'x', basis: editAt }]), /outside/);
    await assert.rejects(store.commit([{ kind: 'fav', entity: 2n, fav: true }, { kind: 'textEdit', entity: 1n, field: 'ext/key', offset: 5, removed: 0, text: 'x', basis: editAt }]), /inside a character/);
    assert.equal(store.durableEnd(), end);
    assert.equal(await store.fav(2n), null);
    await store.close();
    store = await engine.Store.open(dir);
    assert.equal(await store.text(1n, 'ext/key'), edited);
    assert.equal(await store.fav(1n), true);
    assert.equal(store.stats().replayBytes, 0);
    await store.close();
});

test('rejects a record that does not fit its kind', async () => {
    const log = await engine.Store.open(path.join(tmp, 'invalid'));
    for (const bad of [
        { kind: 'nope' },
        { kind: 'fav', entity: 1n },
        { kind: 'fav', entity: 1n, fav: true, extra: 1 },
        { kind: 'fav', entity: -1, fav: true },
        { kind: 'fav', entity: 1.5, fav: true },
        { kind: 'fav', entity: 2n ** 63n, fav: true },
        { kind: 'fav', entity: 1n, fav: 1 },
        { kind: 'textEdit', entity: 1n, field: 0, offset: 0, removed: 0, text: '' },
        { kind: 'textEdit', entity: 1n, field: 1, offset: 2 ** 53, removed: 0, text: '' },
        { kind: 'messageAppend', ...message, parent: null },
        { kind: 'textValue', entity: 1n, message: 1n, field: 1, text: '' },
        { kind: 'keyMap', key: Buffer.from('x') },
        { kind: 'moved', from: 0n },
    ]) {
        assert.throws(() => log.commit([samples[0], bad]), /./, JSON.stringify(bad, (_, v) => typeof v === 'bigint' ? `${v}n` : v));
    }
    assert.equal((await log.feed(0n, 10)).records.length, 0);
    await log.close();
});

test('resolves concurrent commits with their own positions', async () => {
    const log = await engine.Store.open(path.join(tmp, 'concurrent'));
    const commits = Array.from({ length: 200 }, (_, i) => [{ kind: 'fav', entity: BigInt(i), fav: true }]);
    const results = await Promise.all(commits.map(c => log.commit(c)));
    for (const [i, [p]] of results.entries()) {
        assert.deepEqual(await log.read(p), { ...commits[i][0], position: p });
    }
    assert.ok(log.stats().logRounds < 200, `${log.stats().logRounds} rounds for 200 commits`);
    await log.close();
    await assert.rejects(log.commit(commits[0]), /closed/);
});

test('rejects a position that is not a record start', async () => {
    const log = await engine.Store.open(path.join(tmp, 'position'));
    const [p] = await log.commit([samples[0]]);
    await assert.rejects(log.read(p + 1n), /not a record's start/);
    await assert.rejects(log.read(log.durableEnd()), /not durable/);
    await log.close();
});

test('searches a history\'s messages by word and phrase', async () => {
    const dir = path.join(tmp, 'search');
    let store = await engine.Store.open(dir);
    const say = (id, owner, text) => ({ kind: 'messageAppend', id, owner, time: 1, text, flags: NOBODY, session: 1n, user: 1n });
    await store.commit([
        { kind: 'keyMap', session: 1n, key: Buffer.from('s') },
        { kind: 'keyMap', user: 1n, key: Buffer.from('u') },
        history(5n), history(6n),
        say(1n, 5n, 'The Dragon sleeps.'),
        say(2n, 5n, 'a dragon? No, a drake'),
        say(3n, 5n, 'Café au lait \ud800 dragon dragon'),
        say(4n, 6n, 'dragon of another history'),
    ]);
    const search = (clauses, extra = {}) => store.search({ scope: { chat: 5n }, clauses, limit: 10, ...extra });
    let found = await search([{ text: 'dragon' }]);
    assert.deepEqual(found.hits.map(h => h.doc), [3n, 1n, 2n]);
    assert.equal(found.total, 3);
    assert.ok(found.totalExact && found.pageExact && !found.more);
    assert.deepEqual((await search([{ text: 'cafe' }, { text: 'dragon' }])).hits.map(h => h.doc), [3n]);
    assert.deepEqual((await search([{ text: 'the dragon', quoted: true }])).hits.map(h => h.doc), [1n]);
    assert.deepEqual((await search([{ text: 'dragon' }, { text: 'drake', negate: true }])).hits.map(h => h.doc), [3n, 1n]);
    const page = await search([{ text: 'dragon' }], { limit: 1 });
    assert.ok(page.more);
    const next = await search([{ text: 'dragon' }], { limit: 1, after: page.next });
    assert.deepEqual(next.hits.map(h => h.doc), [1n]);
    await assert.rejects(async () => store.search({ scope: 'nope', clauses: [], limit: 1 }), /no search scope/);
    await store.close();
    store = await engine.Store.open(dir);
    found = await search([{ text: 'DRAGON' }]);
    assert.deepEqual(found.hits.map(h => h.doc), [3n, 1n, 2n]);
    await store.close();
});

test('shares one store per directory until close', async () => {
    const dir = path.join(tmp, 'shared');
    const opening = engine.Store.open(dir);
    const sync = engine.Store.openSync(dir);
    const store = await opening;
    await store.commit([
        { kind: 'entityCreate', entity: 1n, type: 3, key: '1', added: 0 },
        { kind: 'jsonValue', entity: 1n, field: 41, json: '' },
        { kind: 'textValue', entity: 1n, field: 'name', text: 'Lore' },
        { kind: 'entityCreate', entity: 2n, type: 4, key: '2', added: 0 },
        { kind: 'textValue', entity: 2n, field: 'content', text: 'hi' },
        { kind: 'histSet', entity: 3n, field: '\x01place', value: '{"entry":"2","position":10,"displayIndex":-1.5}', json: true, id: 1n, time: 0 },
        { kind: 'entityCreate', entity: 3n, type: 5, key: '1:0', added: 0 },
    ]);
    const book = sync.worldBookSync(1n);
    assert.equal(book.id, 1n);
    assert.equal(book.entity.values.find(v => v.field === 'name')?.text, 'Lore');
    assert.equal(book.entity.values.find(v => v.field === 41)?.json, '');
    assert.deepEqual(
        book.entries.map(({ entity, ...place }) => [place, entity.values.map(v => v.text)]),
        [[{ place: 3n, entry: 2n, key: '0', position: 10, displayIndex: -1.5 }, ['hi']]],
    );
    assert.equal(sync.worldBookSync(9n), null);
    await sync.close();
    const after = engine.Store.openSync(dir);
    assert.equal(after.worldBookSync(1n).entries.length, 1, 'a closed store is opened again');
    await after.close();
});

test('rejects opening a store open in another process', async () => {
    const dir = path.join(tmp, 'other-process');
    const store = await engine.Store.open(dir);
    await store.commit(samples);
    const files = () => fs.readdirSync(dir, { recursive: true }).sort().map(f => [f, fs.statSync(path.join(dir, f)).isFile() ? fs.readFileSync(path.join(dir, f)) : null]);
    const open = () => spawnSync(process.execPath, ['--input-type=module', '-e', `
        import { loadEngine } from ${JSON.stringify(pathToFileURL(path.join(import.meta.dirname, 'load.js')).href)};
        try { loadEngine().binding.Store.openSync(process.argv[1]); } catch (e) { console.log(e.message); process.exit(0); }
        process.exit(1);
    `, dir], { encoding: 'utf8' });
    // This process may still write its own files in the background; the refused one would change them every time.
    let before = files(), child = open();
    for (let i = 0; i < 5 && !isDeepStrictEqual(files(), before); i++) [before, child] = [files(), open()];
    assert.equal(child.status, 0, child.stderr);
    assert.match(child.stdout, /is already open/);
    assert.ok(child.stdout.includes(dir), child.stdout);
    assert.deepEqual(files(), before);
    assert.equal((await store.feed(0n, 100)).records.length, samples.length);
    await store.close();
});

test('cuts off a torn last group on reopen', async () => {
    const dir = path.join(tmp, 'torn');
    let log = await engine.Store.open(dir);
    const kept = await log.commit(samples.slice(0, 3));
    const end = log.durableEnd();
    await log.commit(samples.slice(3, 6));
    await log.close();
    fs.rmSync(path.join(dir, 'runs'), { recursive: true });
    dropRepairData(dir);
    const [file] = logFiles(dir);
    fs.truncateSync(path.join(dir, file), fs.statSync(path.join(dir, file)).size - 1);
    log = await engine.Store.open(dir);
    assert.equal(log.durableEnd(), end);
    assert.equal(fs.statSync(path.join(dir, file)).size, Number(end));
    assert.deepEqual((await log.feed(0n, 100)).records.map(r => r.position), kept);
    await log.close();
});

test('fails to open on damage before whole groups', async () => {
    const dir = path.join(tmp, 'damaged');
    const log = await engine.Store.open(dir);
    await log.commit(samples.slice(0, 3));
    const [second] = await log.commit(samples.slice(3, 5));
    await log.commit(samples.slice(5, 6));
    await log.close();
    dropRepairData(dir);
    const [file] = logFiles(dir);
    const bytes = fs.readFileSync(path.join(dir, file));
    bytes[Number(second) + 1] ^= 0x40;
    fs.writeFileSync(path.join(dir, file), bytes);
    await assert.rejects(engine.Store.open(dir), new RegExp(`${file} is damaged: .* but 1 whole groups follow .*Nothing was changed`));
    assert.deepEqual(fs.readFileSync(path.join(dir, file)), bytes);
});

test('fails to open a log shorter than its runs', async () => {
    const dir = path.join(tmp, 'short');
    const log = await engine.Store.open(dir);
    await log.commit(samples.slice(0, 3));
    const end = log.durableEnd();
    await log.commit(samples.slice(3, 6));
    await log.close();
    dropRepairData(dir);
    const [file] = logFiles(dir);
    fs.truncateSync(path.join(dir, file), Number(end));
    await assert.rejects(engine.Store.open(dir), /runs cover the log up to/);
});

test('finds library entities by key and pages them in order', async () => {
    const dir = path.join(tmp, 'library');
    const store = await engine.Store.open(dir);
    await store.commit([{ kind: 'entityCreate', entity: 100n, type: 2, key: 'tag-a', added: 0 }]);
    const names = ['Zed', 'émile', 'Ana', 'bob'];
    for (const [i, n] of names.entries()) {
        const e = BigInt(i + 1);
        await store.commit([
            { kind: 'entityCreate', entity: e, type: 0, key: `${n}.png`, added: 1000 + i },
            { kind: 'textValue', entity: e, field: 1, text: n },
            { kind: 'dataSize', entity: e, size: 10 * (i + 1) },
            { kind: 'jsonValue', entity: e, field: 'ext:depth_prompt', json: '{"depth":4}' },
            ...(i % 2 ? [{ kind: 'tagAssign', entity: e, tag: 100n, assigned: true }] : []),
        ]);
    }
    await assert.rejects(store.commit([{ kind: 'entityCreate', entity: 9n, type: 0, key: 'Ana.png', added: 1 }]), /with that key exists/);
    assert.deepEqual(await store.libraryIds([[0, 'Ana.png'], [0, 'nobody.png'], [2, 'tag-a']]), [3n, null, 100n]);
    assert.equal(await store.libraryNextId(), 101n);
    const page = await store.libraryPage({ characters: true, groups: true, sort: { key: 0 }, limit: 3, count: true });
    assert.deepEqual(page.ids, [3n, 4n, 2n]);
    assert.equal(page.total, 4);
    assert.equal(page.totalExact, true);
    const next = await store.libraryPage({ characters: true, groups: true, sort: { key: 0 }, limit: 3, cursor: page.cursor });
    assert.deepEqual(next.ids, [1n]);
    const tagged = await store.libraryPage({ characters: true, allTags: [100n], sort: { key: 5, desc: true }, count: true });
    assert.deepEqual(tagged.ids, [4n, 2n]);
    const random = await store.libraryPage({ characters: true, sort: { seed: -7 }, limit: 10 });
    assert.deepEqual([...random.ids].sort(), [1n, 2n, 3n, 4n]);
    const [entity, none] = await store.libraryEntities([2n, 50n]);
    assert.equal(none, null);
    assert.equal(entity.key, 'émile.png');
    assert.equal(entity.dataSize, 20);
    assert.deepEqual(entity.tags, [100n]);
    assert.deepEqual(entity.values.map(v => [v.field, v.text ?? v.json]).sort(), [[1, 'émile'], ['ext:depth_prompt', '{"depth":4}']]);
    await store.commit([{ kind: 'entityUpdate', entity: 3n, type: 0, key: 'zz.png', added: 5000 }]);
    await assert.rejects(store.commit([{ kind: 'entityUpdate', entity: 1n, type: 0, key: 'zz.png', added: 1 }]), /with that key exists/);
    assert.deepEqual(await store.libraryIds([[0, 'Ana.png'], [0, 'zz.png']]), [null, 3n]);
    assert.deepEqual((await store.libraryPage({ characters: true, sort: { key: 2, desc: true }, limit: 1 })).ids, [3n]);
    await store.close();
});

test('reads chat trees, sessions, state and stats', async () => {
    const store = await engine.Store.open(path.join(tmp, 'chat'));
    const say = (id, parent, text, extra = {}) => ({ kind: 'messageAppend', id, ...(parent === null ? {} : { parent }), owner: 3n, speaker: 30n, time: 1_700_000_000_000 + Number(id), text, flags: 0, user: 1n, ...extra });
    const at = await store.commit([
        { kind: 'keyMap', session: 1n, key: Buffer.from('0190a1b2-0000-7000-8000-00000000000a') },
        { kind: 'keyMap', user: 1n, key: Buffer.from('default-user') },
        history(3n),
        { kind: 'entityCreate', entity: 30n, type: 0, key: 'ana.png', added: 0 },
        { kind: 'stateChange', id: 1n, tree: 3n, time: 5, author: 0, key: 'x', value: '1' },
        { kind: 'stateChange', id: 2n, tree: 3n, time: 5, author: 0, key: 'present:30', value: 'true' },
        say(0n, null, 'Hello'),
        say(1n, 0n, 'reply one', { session: 1n, sendKey: Buffer.alloc(16, 1) }),
        say(2n, 0n, 'reply two'),
        { kind: 'jsonValue', message: 1n, field: 'api', json: '"openai"' },
        { kind: 'messageTime', message: 1n, field: 6, delta: -5 },
        { kind: 'stateChange', id: 0n, message: 1n, time: 5, author: 0, key: 'note', value: '"hi"' },
        { kind: 'positionCreate', id: 9n, mode: 2, session: 1n, user: 1n, pointer: 1n },
        { kind: 'positionName', id: 9n, name: 'Checkpoint' },
        { kind: 'itemization', message: 1n, raw: true, data: Buffer.from([1, 2, 3]) },
    ]);
    const [m0, m1, none] = await store.chatQuery('messages', { ids: [0n, 1n, 77n] });
    assert.equal(none, null);
    assert.equal(m0.parent, null);
    assert.deepEqual(m0.texts, [{ field: 1, text: 'Hello', version: at[6] }]);
    assert.equal(m1.parent, 0n);
    assert.equal(m1.depth, 2n);
    assert.deepEqual(m1.values, [{ field: 'api', json: '"openai"', version: at[9] }]);
    assert.deepEqual(m1.times, [{ field: 6, delta: -5, version: at[10] }]);
    assert.deepEqual(m1.itemized, { raw: true });
    assert.deepEqual(m1.branches, [9n]);
    assert.deepEqual(m1.sendKey, Buffer.alloc(16, 1));
    assert.deepEqual(await store.chatQuery('children', { parent: 0n, tree: 3n, limit: 1 }), { ids: [1n], more: true, total: 2 });
    assert.deepEqual(await store.chatQuery('children', { tree: 3n, limit: 5 }), { ids: [0n], more: false, total: 1 });
    assert.deepEqual(await store.chatQuery('path', { tree: 3n, at: 1n }), [0n, 1n]);
    assert.equal(await store.chatQuery('landing', { tree: 3n, session: 1n }), 1n);
    assert.deepEqual((await store.chatQuery('sessions', { ids: [1n, 5n] }))[1], null);
    assert.deepEqual(await store.chatQuery('userInTree', { user: 1n, tree: 3n }), { session: 1n, at: 1n });
    assert.deepEqual(await store.chatQuery('history', { session: 1n, limit: 10 }), [{ n: 1, target: 1n, tree: null, deleted: false }]);
    // An estimate until the depths that the commit left for later are worked out.
    let counted;
    do counted = await store.chatQuery('messageCount', { tree: 3n, at: 1n }); while (counted.estimate);
    assert.deepEqual(counted, { count: 2, estimate: false });
    const drafted = await store.commit([
        history(40n),
        { kind: 'draftValue', message: 1n, text: 'after reply one' },
        { kind: 'draftValue', tree: 40n, text: 'at the root' },
        { kind: 'draftValue', tree: 40n, group: 2, text: 'after greeting 2' },
        { kind: 'draftEdit', tree: 40n, group: 2, offset: 0, removed: 1, text: 'A', basis: null },
    ]);
    assert.deepEqual(await store.chatQuery('draft', { message: 1n }), { text: 'after reply one', version: drafted[1] });
    assert.equal(await store.chatQuery('draft', { message: 0n }), null);
    assert.deepEqual(await store.chatQuery('draft', { tree: 40n }), { text: 'at the root', version: drafted[2] });
    assert.deepEqual(await store.chatQuery('draft', { tree: 40n, group: 2 }), { text: 'After greeting 2', version: drafted[4] });
    await store.commit([{ kind: 'draftValue', message: 1n, text: '' }]);
    assert.equal(await store.chatQuery('draft', { message: 1n }), null);
    assert.deepEqual(await store.chatQuery('ids', { space: 1, keys: ['0190a1b2-0000-7000-8000-00000000000a', 'nope'] }), [1n, null]);
    assert.deepEqual(await store.chatQuery('keyStates', { space: 1, keys: ['0190a1b2-0000-7000-8000-00000000000a', 'nope'] }), [{ id: 1n }, null]);
    assert.deepEqual(await store.chatQuery('nextIds', {}), { message: 3n, position: 10n, user: 2n, change: 3n });
    const [b] = await store.chatQuery('treeBookmarks', { tree: 3n, limit: 10 });
    assert.deepEqual(b, { id: 9n, at: 1n, root: null, mode: 2, name: 'Checkpoint', createdAt: 1n, time: 1_700_000_000_001, session: 1n, user: 1n });
    assert.deepEqual(await store.chatQuery('state', { tree: 3n, at: 1n }), [
        { field: 'note', json: '"hi"' },
        { field: 'present:30', json: 'true' },
        { field: 'x', json: '1' },
    ]);
    assert.deepEqual(await store.chatQuery('state', { tree: 3n, at: 2n }), [{ field: 'present:30', json: 'true' }, { field: 'x', json: '1' }]);
    const { characters: [said] } = await store.chatQuery('stats', { characters: [30n] });
    assert.equal(said.charMsgs, 2);
    assert.equal(said.swipes, 1);
    assert.deepEqual(await store.chatQuery('stated', { tree: 3n, at: 1n, prefix: 'present:' }), [{ field: 'present:30', json: 'true', change: 2n, message: null }]);
    assert.deepEqual(await store.chatQuery('stated', { tree: 3n, at: 1n, keys: ['note', 'none'] }), [{ field: 'note', json: '"hi"', change: 0n, message: 1n }]);
    assert.deepEqual(await store.chatQuery('who', { tree: 3n, at: 1n }), { characters: [{ character: 30n, played: false }], settled: true });
    assert.deepEqual(await store.chatQuery('matchingStarts', { state: [{ key: 'x', value: '1' }, { key: 'present:30', value: 'true' }] }), [3n]);
    assert.deepEqual(await store.chatQuery('matchingStarts', { state: [{ key: 'x', value: '2' }] }), []);
    assert.deepEqual(await store.chatQuery('itemization', { message: 1n }), { raw: true, data: Buffer.from([1, 2, 3]) });
    assert.deepEqual(await store.chatQuery('sent', { owner: 3n, keys: [Buffer.alloc(16, 1), Buffer.alloc(16, 2)] }), [1n, null]);
    assert.throws(() => store.chatQuery('nope', {}), /no chat read/);
    await store.close();
});

test('gives a character and its chats back from the bin', async () => {
    const store = await engine.Store.open(path.join(tmp, 'bin'));
    await store.commit([
        { kind: 'keyMap', user: 1n, key: Buffer.from('u') },
        history(3n),
        { kind: 'entityCreate', entity: 30n, type: 0, key: 'ana.png', added: 0 },
        { kind: 'textValue', entity: 30n, field: 1, text: 'Ana' },
        { kind: 'stateChange', id: 1n, tree: 3n, time: 5, author: 0, key: 'present:30', value: 'true' },
        { kind: 'messageAppend', id: 1n, owner: 3n, speaker: 30n, time: 1, text: 'Hi', flags: 0, user: 1n },
    ]);
    const chats = () => store.chatQuery('ends', { character: 30n, limit: 50 });
    const linked = () => store.chatQuery('linkedStates', { characters: [30n] });
    while ((await chats()).length === 0 || !(await linked()).settled) await new Promise(setImmediate);
    const before = await chats();
    const { alone } = await linked();
    assert.deepEqual([alone.histories, alone.states], [[3n], []]);
    await store.commit([
        { kind: 'binned', entity: 30n, time: 9 },
        ...alone.histories.map((/** @type {bigint} */ h) => ({ kind: 'binned', entity: h, withEntity: 30n, time: 9 })),
    ]);
    assert.deepEqual(await store.libraryIds([[0, 'ana.png']]), [null]);
    const [item] = await store.chatQuery('bin', { limit: 10 });
    assert.deepEqual(item.thing, { entity: 30n });
    assert.equal(item.count, 2);
    await store.commit([{ kind: 'binRestored', entity: 30n }]);
    assert.deepEqual(await store.libraryIds([[0, 'ana.png']]), [30n]);
    while ((await chats()).length === 0) await new Promise(setImmediate);
    assert.deepEqual(await chats(), before);
    await store.close();
});

test('gives the pinned bookmarks above a message, nearest first, and its reads meet each change to them', async () => {
    const store = await engine.Store.open(path.join(tmp, 'pinned-above'));
    const say = (id, parent) => ({ kind: 'messageAppend', id, ...(parent === null ? {} : { parent }), owner: 3n, time: 1_700_000_000_000 + Number(id), text: `m${id}`, flags: NOBODY, user: 1n });
    const mark = (id, at, mode = 2) => ({ kind: 'positionCreate', id, mode, session: 1n, user: 1n, pointer: at });
    await store.commit([
        { kind: 'keyMap', session: 1n, key: Buffer.from('0190a1b2-0000-7000-8000-00000000000b') },
        { kind: 'keyMap', user: 1n, key: Buffer.from('default-user') },
        history(3n),
        say(0n, null), say(1n, 0n), say(2n, 1n), say(3n, 0n),
        mark(10n, 0n), mark(11n, 1n), mark(12n, 1n, 1), mark(13n, 3n),
        { kind: 'positionRoot', id: 14n, mode: 2, session: 1n, user: 1n, tree: 3n, time: 1_700_000_000_000 },
    ]);
    /** @type {unknown[]} */
    const told = [];
    store.watch(changes => told.push(changes));
    const above = async () => {
        const r = openReading();
        const ids = await r.run(() => store.chatQuery('pinnedAbove', { tree: 3n, at: 2n }));
        r.end();
        return { ids, meets: async (/** @type {object[]} */ records) => {
            const before = told.length;
            await store.commit(records);
            return told.slice(before).some(changes => r.visited().meets(changes));
        } };
    };
    assert.deepEqual(await store.chatQuery('pinnedAbove', { tree: 3n }), [14n]);
    const steps = [
        [[], [11n, 10n, 14n]],
        [[{ kind: 'messageParent', message: 2n, parent: 3n, user: 1n }], [13n, 10n, 14n]],
        [[{ kind: 'positionMode', id: 13n, mode: 1 }], [10n, 14n]],
        [[{ kind: 'positionMove', id: 11n, time: 1_700_000_000_100, at: 2n }], [11n, 10n, 14n]],
        [[{ kind: 'positionDelete', id: 10n }], [11n, 14n]],
        [[{ kind: 'positionMode', id: 14n, mode: 1 }], [11n]],
    ];
    let read = await above();
    for (const [records, ids] of steps) {
        if (records.length) assert.ok(await read.meets(records), JSON.stringify(records, (_, v) => (typeof v === 'bigint' ? String(v) : v)));
        read = await above();
        assert.deepEqual(read.ids, ids);
    }
    await store.commit([mark(15n, 1n)]);
    assert.deepEqual((await above()).ids, [11n]);
    await store.close();
});

test('installs a bulk load\'s records at once', async () => {
    const dir = path.join(tmp, 'load');
    const store = await engine.Store.open(dir);
    const load = store.load();
    assert.throws(() => store.load(), /already running/);
    const names = ['Zed', 'émile', 'Ana', 'bob'];
    for (const [i, n] of names.entries()) {
        const e = BigInt(i + 1);
        await load.add([
            { kind: 'textValue', entity: e, field: 1, text: n },
            { kind: 'fav', entity: e, fav: i === 2 },
            { kind: 'entityCreate', entity: e, type: 0, key: `${n}.png`, added: 1000 + i },
        ]);
    }
    assert.deepEqual(await store.libraryIds([[0, 'Ana.png']]), [null]);
    const stats = await load.finish();
    assert.equal(stats.records, 12);
    assert.ok(stats.numberEntries > 0);
    await assert.rejects(load.finish(), /finished/);
    assert.deepEqual(await store.libraryIds([[0, 'Ana.png']]), [3n]);
    const page = await store.libraryPage({ characters: true, sort: { key: 0 }, limit: 10, count: true });
    assert.deepEqual(page.ids, [3n, 4n, 2n, 1n]);
    const random = await store.libraryPage({ characters: true, sort: { seed: 3 }, limit: 10 });
    assert.deepEqual([...random.ids].sort(), [1n, 2n, 3n, 4n]);
    const found = await store.librarySearch({ characters: true, clauses: [{ text: 'emile' }], relevance: true, limit: 5 });
    assert.deepEqual(found.ids, [2n]);
    const again = store.load();
    await again.add([{ kind: 'entityCreate', entity: 9n, type: 0, key: 'late.png', added: 1 }]);
    await assert.rejects(again.finish(), /only into a store with none/);
    assert.deepEqual(await store.libraryIds([[0, 'late.png']]), [null]);
    const dropped = store.load();
    await dropped.add([{ kind: 'messageAppend', id: 1n, owner: 3n, time: 1, text: 'x', flags: NOBODY, user: 1n }]);
    dropped.abandon();
    await store.close();
    const reopened = await engine.Store.open(dir);
    assert.deepEqual(await reopened.libraryIds([[0, 'Ana.png'], [0, 'late.png']]), [3n, null]);
    await reopened.close();
});

const TREES = [3_000n, 700_000n, 9_000_000n];
const SPEAKERS = [2_000n, 2_001n];
/**
 * @param {number} o
 * @param {number} i
 */
const messageId = (o, i) => 50_000n + BigInt(i) * 4_096n + BigInt(o);

function chatRecords() {
    const words = ['dragon', 'knight', 'quiet', 'ember', 'river', 'storm'];
    const records = [];
    let change = 1n;
    for (const [o, owner] of TREES.entries()) {
        const ids = [];
        for (let i = 0; i < 60; i++) {
            const m = messageId(o, i);
            const parent = i === 0 ? undefined : ids[Math.floor((i - 1) / 2)];
            records.push({ kind: 'messageAppend', id: m, ...(parent ? { parent } : {}), owner, time: 1_700_000_000_000 + (i % 7), text: `${words[i % 6]} ${words[(i * 5) % 6]} number ${i}`, flags: (i % 2) | (i % 4 ? 0 : NOBODY), ...(i % 4 ? { speaker: SPEAKERS[i % 2] } : {}), user: 1n, ...(i % 9 === 0 ? { sendKey: Buffer.from(`key-${owner}-${i}`) } : {}) });
            records.push({ kind: 'keyMap', message: m, key: Buffer.from(`old-${owner}-${i}`) });
            if (i % 3 === 0) records.push({ kind: 'jsonValue', message: m, field: 'extra.api', json: '"openai"' });
            if (i % 4 === 0) records.push({ kind: 'messageTime', message: m, field: 6, delta: -i });
            if (i % 5 === 0) records.push({ kind: 'itemization', message: m, raw: i % 2 === 0, data: Buffer.from(`prompt ${i}`) });
            if (i % 7 === 0) records.push({ kind: 'textValue', message: m, field: 1, text: `replaced ${words[i % 6]}` });
            if (i % 8 === 0) records.push({ kind: 'stateChange', id: change++, message: m, time: 5, author: 4, key: 'note', value: `"n${i}"`, user: 1n });
            ids.push(m);
        }
        records.push({ kind: 'stateChange', id: change++, tree: owner, time: 5, author: 4, key: 'root', value: '1', user: 1n });
    }
    return records;
}

/** @param {unknown} v */
function withoutPositions(v) {
    if (Array.isArray(v)) return v.map(withoutPositions);
    if (v && typeof v === 'object' && !Buffer.isBuffer(v)) return Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'position' && k !== 'version').map(([k, x]) => [k, withoutPositions(x)]));
    return v;
}

test('reads bulk-loaded chats like committed ones', async () => {
    const committed = await engine.Store.open(path.join(tmp, 'chats-committed'));
    const loaded = await engine.Store.open(path.join(tmp, 'chats-loaded'));
    const user = [
        { kind: 'keyMap', user: 1n, key: Buffer.from('u') },
        ...TREES.map(history),
        ...SPEAKERS.map(entity => ({ kind: 'entityCreate', entity, type: 0, key: `${entity}.png`, added: 0 })),
    ];
    await committed.commit(user);
    await loaded.commit(user);
    const records = chatRecords();
    for (let i = 0; i < records.length; i += 97) await committed.commit(records.slice(i, i + 97));
    const load = loaded.load();
    for (let i = 0; i < records.length; i += 97) await load.add(records.slice(i, i + 97));
    await load.finish();
    const ids = records.filter(r => r.kind === 'messageAppend').map(r => r.id);
    const read = async (/** @type {any} */ s) => {
        const keys = TREES.flatMap((owner, o) => Array.from({ length: 60 }, (_, i) => [`old-${owner}-${i}`, messageId(o, i)]));
        const out = { messages: await s.chatQuery('messages', { ids }), stats: await s.chatQuery('stats', { characters: SPEAKERS }), keys: await s.chatQuery('ids', { space: 0, keys: keys.map(k => k[0]) }) };
        assert.deepEqual(out.keys, keys.map(k => k[1]));
        for (const tree of TREES) {
            out[`roots ${tree}`] = await s.chatQuery('children', { tree, limit: 100 });
            out[`search ${tree}`] = await s.search({ scope: { chat: tree }, clauses: [{ text: 'dragon' }], limit: 100 });
            out[`state ${tree}`] = await s.chatQuery('state', { tree });
            out[`sent ${tree}`] = await s.chatQuery('sent', { owner: tree, keys: [Buffer.from(`key-${tree}-9`), Buffer.from(`key-${tree}-18`)] });
        }
        for (const m of ids) {
            const tree = TREES[Number((m - 50_000n) % 4_096n)];
            out[`children ${m}`] = await s.chatQuery('children', { tree, parent: m, limit: 100 });
            out[`path ${m}`] = await s.chatQuery('path', { tree, at: m });
            out[`state at ${m}`] = await s.chatQuery('state', { tree, at: m });
            out[`count ${m}`] = await s.chatQuery('messageCount', { tree, at: m });
        }
        return withoutPositions(out);
    };
    assert.deepEqual(await read(loaded), await read(committed));
    await committed.close();
    await loaded.close();
});
