import assert from 'node:assert/strict';
import { afterEach, jest, spyOn, test } from 'bun:test';

import { damageText, damageable } from '../tests/util/damage.js';
import { TYPE } from './library-codes.js';

const { emptyUser } = await import('../tests/converted-user.fixture.js');
const { closeUserStores, userStore } = await import('./user-stores.js');

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
});

test('a damaged log file is logged once when it is found', async () => {
    const user = await emptyUser('st-damaged-log-files-test-');
    await closeUserStores();
    const logged = spyOn(console, 'error').mockImplementation(() => {});
    jest.useFakeTimers();
    const { lib } = await userStore(user.directories, 'u');
    const entity = lib.nextId++;
    await lib.store.commit([
        { kind: 'entityCreate', entity, type: TYPE.character, key: 'Ada.png', added: 0 },
        { kind: 'textValue', entity, field: 1, text: damageable('ada') },
    ]);
    assert.equal(damageText(user, 'ada'), 1);
    jest.advanceTimersByTime(60_000);
    assert.deepEqual(logged.mock.calls, []);

    assert.ok((await lib.store.libraryEntities([entity]))[0].damaged);
    jest.advanceTimersByTime(120_000);
    assert.deepEqual(logged.mock.calls, [['[user-stores] u: record log file log-0000000000000000.blk is damaged: records in at least 1 place can\'t be read.']]);
    jest.useRealTimers();
    await user.close();
});

test('files already known as damaged are logged at opening, with their record count', async () => {
    const { logDamagedFiles } = await import('./damaged-log-files.js');
    const logged = spyOn(console, 'error').mockImplementation(() => {});
    const damagedLogFiles = [{ file: 'log-a.blk', records: 12, atLeast: false, offsets: [] }, { file: 'log-b.blk', records: 1, atLeast: true, offsets: [] }];
    logDamagedFiles({ stats: () => ({ damagedLogFiles }) }, 'u')();
    assert.deepEqual(logged.mock.calls.flat(), [
        '[user-stores] u: record log file log-a.blk was damaged before it had checksums: 12 records in it may be wrong.',
        '[user-stores] u: record log file log-b.blk was damaged before it had checksums: at least 1 record in it may be wrong.',
    ]);
});
