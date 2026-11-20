import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { startServer } from './e2e-st-server.js';
import { SEED_DONE_MARKER } from './e2e-run-root.js';

export default async function globalSetup() {
    const seedRoot = path.join(/** @type {string} */ (process.env.ST_E2E_RUN_ROOT), 'seed');
    fs.mkdirSync(seedRoot);
    const testsDir = path.dirname(fileURLToPath(import.meta.url));
    const seeded = spawnSync(process.execPath, [path.join(testsDir, 'e2e-seed-store.js'), seedRoot], { cwd: testsDir, stdio: 'inherit' });
    if (seeded.status !== 0) {
        throw new Error(`seeding the converted store failed (code ${seeded.status}, signal ${seeded.signal})`);
    }
    const server = await startServer(seedRoot);
    try {
        const browser = await chromium.launch();
        try {
            const page = await browser.newPage({ baseURL: server.baseURL });
            await page.goto('/');
            await page.locator('dialog[open] .onboarding').waitFor({ state: 'visible' });
            // A reader's macro request can carry the pending onboarding settings before the save debounce fires.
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
