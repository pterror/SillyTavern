import { describe, test, expect, beforeAll } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { testTmpdir } from './util/temp-run-root.js';

const handle = 'backup-test-user';
let backupsDir;
/** @type {typeof import('../src/endpoints/settings.js').isDuplicateBackup} */
let isDuplicateBackup;

beforeAll(async () => {
    globalThis.DATA_ROOT = fs.mkdtempSync(path.join(testTmpdir(), 'st-settings-backup-latest-test-'));
    const { getUserDirectories } = await import('../src/users.js');
    backupsDir = getUserDirectories(handle).backups;
    fs.mkdirSync(backupsDir, { recursive: true });
    ({ isDuplicateBackup } = await import('../src/endpoints/settings.js'));
});

describe('settings backup duplicate check', () => {
    test('compares against the newest backup name regardless of ctime', () => {
        const newest = path.join(backupsDir, `settings_${handle}_20260926-150503.json`);
        const older = path.join(backupsDir, `settings_${handle}_20260926-150448.json`);
        fs.writeFileSync(newest, '{"newest":true}');
        fs.writeFileSync(older, '{"older":true}');
        while (fs.statSync(older).ctimeMs <= fs.statSync(newest).ctimeMs) {
            fs.utimesSync(older, new Date(), new Date());
        }

        expect(isDuplicateBackup(handle, '{"newest":true}')).toBe(true);
        expect(isDuplicateBackup(handle, '{"older":true}')).toBe(false);
    });
});
