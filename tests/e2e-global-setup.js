import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, request } from '@playwright/test';
import { startServer } from './e2e-st-server.js';
import { SEED_DONE_MARKER } from './e2e-run-root.js';
import { ACCOUNT_HANDLE, ACCOUNT_NAME, logIn, post } from './e2e-accounts.js';

export default async function globalSetup() {
    const seedRoot = path.join(/** @type {string} */ (process.env.ST_E2E_RUN_ROOT), 'seed');
    fs.mkdirSync(seedRoot);
    const testsDir = path.dirname(fileURLToPath(import.meta.url));
    const seeded = spawnSync(process.execPath, [path.join(testsDir, 'e2e-seed-store.js'), seedRoot, ACCOUNT_HANDLE], { cwd: testsDir, stdio: 'inherit' });
    if (seeded.status !== 0) {
        throw new Error(`e2e-seed-store.js failed (code ${seeded.status}, signal ${seeded.signal})`);
    }
    const server = await startServer(seedRoot, { accounts: true });
    try {
        const admin = await request.newContext({ baseURL: server.baseURL });
        /** @type {any} */
        let storageState;
        try {
            await post(admin, await logIn(admin, 'default-user'), '/api/users/create', { handle: ACCOUNT_HANDLE, name: ACCOUNT_NAME });
            const account = await request.newContext({ baseURL: server.baseURL });
            await logIn(account, ACCOUNT_HANDLE);
            storageState = await account.storageState();
            await account.dispose();
        } finally {
            await admin.dispose();
        }
        const browser = await chromium.launch();
        try {
            const page = await browser.newPage({ baseURL: server.baseURL, storageState });
            await page.goto('/');
            await page.locator('dialog[open] .onboarding').waitFor({ state: 'visible' });
            // A /api/macros/values request can carry the pending onboarding settings before the save-partial
            // debounce fires, so either response may be the one that saves `firstRun: false`.
            const saved = page.waitForResponse(response => {
                if (!response.ok()) return false;
                const pathname = new URL(response.url()).pathname;
                if (pathname !== '/api/settings/save-partial' && pathname !== '/api/macros/values') return false;
                const body = JSON.parse(response.request().postData() ?? '{}');
                if (pathname === '/api/settings/save-partial') return body.keys?.firstRun === false;
                return body.settings_changes?.keys?.firstRun === false && Boolean(response.headers()['x-st-settings-saved']);
            });
            await page.locator('dialog[open] .popup-button-ok').click();
            await saved;
        } finally {
            await browser.close();
        }
    } finally {
        await server.stop();
    }
    fs.writeFileSync(path.join(seedRoot, SEED_DONE_MARKER), '');
}
