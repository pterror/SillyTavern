import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import express from 'express';
import { uiWindow } from '../tests/util/ui-window.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';


const { keepOldStatsFile, STATS_BACKUP_FILE } = await import('./old-stats-file.js');
const { ui } = await import('./ui-wiring.js');
const stores = await import('./user-stores.js');
const engineBinding = (await import('../engine/load.js')).loadEngine().binding;
stores.setStoreEngine(() => engineBinding);
const { seedMessages } = await import('../tests/converted-user.fixture.js');

const root = fs.mkdtempSync(path.join(testTmpdir(), 'usage-stats-test-'));
const directories = { root };
const SESSION = '0b6f3c1e-8a52-4d1b-9c3e-2f7a6d5e4c3b';
const VIEW = 'usageStats.stats';

function buildTestApp() {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = { profile: { handle: 'default-user' }, directories };
        next();
    });
    app.use('/api/ui/action', ui.router);
    return app;
}

async function showStats(window, payload) {
    const answer = await window.act('usageStats.open', payload);
    assert.equal(answer.ok, true);
    return structuredClone(window.view(VIEW));
}

const T0 = Date.parse('2026-09-01T10:00:00.000Z');

async function seed() {
    const store = await stores.userStore(directories, 'default-user');
    await store.lib.writeCard(directories, 'rex.png', JSON.stringify({ name: 'Rex', spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Rex' } }));
    await store.lib.writeCard(directories, 'nobody.png', JSON.stringify({ name: 'Nobody', spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Nobody' } }));
    const ids = await seedMessages(store, { avatar: 'rex.png' }, null, [
        { name: 'Rex', is_user: false, mes: 'Welcome back.', send_date: T0, extra: {} },
        { name: 'User', is_user: true, mes: 'Hi there Rex', send_date: T0 + 1000, extra: {} },
        {
            name: 'Rex', is_user: false, mes: 'Good to see you, old friend', send_date: T0 + 5000, extra: {},
            gen_started: new Date(T0 + 1000).toISOString(), gen_finished: new Date(T0 + 4000).toISOString(),
        },
        { name: 'User', is_user: true, mes: 'Same', send_date: T0 + 6000, extra: {} },
        { name: 'Rex', is_user: false, mes: 'Indeed', send_date: T0 + 7000, extra: {} },
    ]);
    return { store, ids };
}

async function run() {
    const { store, ids } = await seed();
    let window = await uiWindow(ui, buildTestApp(), { handle: 'default-user', directories }, SESSION);
    try {
        {
            const view = await showStats(window, { of: 'all' });
            assert.equal(view.of, 'all');
            assert.deepEqual(view.counts, {
                firstChat: T0 + 1000,
                generationMs: 3000,
                repliesWithoutTime: 1,
                userMessages: 2,
                characterMessages: 2,
                userWords: 4,
                characterWords: 7,
                swipes: 0,
            });
            assert.equal(view.oldStatsFile, null);
        }

        {
            const rex = await showStats(window, { of: 'character', avatar: 'rex.png' });
            assert.equal(rex.avatar, 'rex.png');
            assert.equal(rex.counts.characterWords, 7);
            const nobody = await showStats(window, { of: 'character', avatar: 'nobody.png' });
            assert.equal(nobody.counts.userMessages, 0, 'a character with no messages shows zeros');
            assert.equal(nobody.counts.firstChat, null);
            const missing = await showStats(window, { of: 'character', avatar: 'missing.png' });
            assert.equal(missing.counts.characterMessages, 0, 'a character that is not stored shows zeros');
        }

        {
            await showStats(window, { of: 'character', avatar: 'rex.png' });
            await seedMessages(store, { avatar: 'rex.png' }, ids.at(-1), [
                { name: 'User', is_user: true, mes: 'One more thing', send_date: T0 + 8000, extra: {} },
            ]);
            while (window.view(VIEW).counts.userMessages !== 3) await window.pushed();
        }

        {
            fs.writeFileSync(path.join(root, 'stats.json'), '{"old":1}');
            keepOldStatsFile(root);
            assert.equal(fs.readFileSync(path.join(root, STATS_BACKUP_FILE), 'utf8'), '{"old":1}');
            fs.writeFileSync(path.join(root, 'stats.json'), '{"old":2}');
            keepOldStatsFile(root);
            assert.equal(fs.readFileSync(path.join(root, STATS_BACKUP_FILE), 'utf8'), '{"old":1}', 'an existing backup is not overwritten');
            const view = await showStats(window, { of: 'all' });
            assert.equal(view.oldStatsFile, STATS_BACKUP_FILE);
        }

        {
            await showStats(window, { of: 'character', avatar: 'rex.png' });
            await window.close();
            window = await uiWindow(ui, buildTestApp(), { handle: 'default-user', directories }, SESSION);
            await window.act('view.open', { key: VIEW });
            assert.equal(window.view(VIEW).avatar, 'rex.png', 'a tab shows what it showed after the server forgot it');
        }
    } finally {
        await window.close();
    }

    console.log('usage-stats.test.js: all assertions passed');
}

try {
    await run();
} finally {
    await stores.closeUserStores();
    fs.rmSync(root, { recursive: true, force: true });
}
