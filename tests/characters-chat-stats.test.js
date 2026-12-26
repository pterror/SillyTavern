/* global BigInt */
import { test, expect, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { characterActions } from './character-actions.fixture.js';
import { emptyUser, saveBranch } from './converted-user.fixture.js';

/** @type {Awaited<ReturnType<typeof emptyUser>>} */
let user;

beforeEach(async () => {
    user = await emptyUser('st-chat-stats-from-row-test-');
});

afterEach(() => user.close());

test('rows have chat_size and date_last_chat from chatStats(), not the chats folder', async () => {
    const characters = await characterActions(user);
    const { character, avatar } = await characters.make('Zorkmid');
    await saveBranch(user.store, { avatar }, 'Zorkmid chat', [{}, { name: 'Zorkmid', is_user: false, mes: 'hello there', send_date: 5678, extra: {} }]);
    const stats = (await user.store.lib.chatStats([BigInt(character)])).get(BigInt(character));
    const expected = [stats?.chat_size, stats?.date_last_chat];
    expect(expected[0]).toBeGreaterThan(0);
    expect(expected[0]).not.toBe(4321);
    expect(expected[1]).toBeGreaterThan(0);
    fs.mkdirSync(path.join(user.directories.chats, 'Zorkmid'), { recursive: true });
    fs.writeFileSync(path.join(user.directories.chats, 'Zorkmid', 'chat.jsonl'), 'x'.repeat(4321));

    const row = await characters.row(character);
    expect([row.chat_size, row.date_last_chat]).toEqual(expected);
}, 30000);
