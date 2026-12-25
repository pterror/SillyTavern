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
    logDamagedFiles({ stats: () => ({ damagedLogFiles, repairedLogFiles: [], damagedRunFiles: [{ file: 'run-a.run', atLeast: true, offsets: [0, 64] }], repairedRunFiles: [], failedSteps: [] }) }, 'u')();
    assert.deepEqual(logged.mock.calls.flat(), [
        '[user-stores] u: record log file log-a.blk is damaged: 12 records in it may be wrong.',
        '[user-stores] u: record log file log-b.blk is damaged: at least 1 record in it may be wrong.',
        '[user-stores] u: run file run-a.run is damaged: 2 parts of it can\'t be read or repaired.',
    ]);
});

test('a repair is logged once, and again when more is repaired', async () => {
    const { logDamagedFiles } = await import('./damaged-log-files.js');
    const logged = spyOn(console, 'warn').mockImplementation(() => {});
    jest.useFakeTimers();
    const repaired = { file: 'log-a.blk', blocks: 1, offsets: [0], written: true };
    const run = { file: 'run-a.run', blocks: 2, offsets: [0, 4096], written: true };
    const stats = () => ({ damagedLogFiles: [], repairedLogFiles: [{ ...repaired }], damagedRunFiles: [], repairedRunFiles: [run], failedSteps: [] });
    const stop = logDamagedFiles({ stats }, 'u', { everyMs: 10 });
    jest.advanceTimersByTime(50);
    Object.assign(repaired, { blocks: 3, written: false });
    jest.advanceTimersByTime(50);
    stop();
    assert.deepEqual(logged.mock.calls.flat(), [
        '[user-stores] u: record log file log-a.blk had 1 damaged block. The data was repaired, but the disk may be failing.',
        '[user-stores] u: run file run-a.run had 2 damaged blocks. The data was repaired, but the disk may be failing.',
        '[user-stores] u: record log file log-a.blk had 3 damaged blocks. The data can still be read, but the repair couldn\'t be saved to the disk, which may be failing.',
    ]);
});

test('background work that failed is logged once', async () => {
    const { logDamagedFiles } = await import('./damaged-log-files.js');
    const logged = spyOn(console, 'error').mockImplementation(() => {});
    jest.useFakeTimers();
    /** @type {{ what: string, why: string }[]} */
    const failedSteps = [];
    const stop = logDamagedFiles({ stats: () => ({ damagedLogFiles: [], repairedLogFiles: [], damagedRunFiles: [], repairedRunFiles: [], failedSteps }) }, 'u', { everyMs: 10 });
    jest.advanceTimersByTime(20);
    failedSteps.push({ what: 'erasing the history of 7', why: 'derived entry inconsistent: bad marker' });
    jest.advanceTimersByTime(50);
    stop();
    assert.deepEqual(logged.mock.calls.flat(), [
        '[user-stores] u: background work failed: erasing the history of 7: derived entry inconsistent: bad marker. It is tried again when the server next starts.',
    ]);
});
