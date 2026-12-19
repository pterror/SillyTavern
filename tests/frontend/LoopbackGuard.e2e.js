import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';
import { HORDE_MODEL } from '../e2e-loopback-only.js';

test.describe('loopback guard', () => {
    test('rejects and reports a page fetch to a non-loopback host', async ({ page, pastLoopback }) => {
        await testSetup.awaitST({ page });
        expect(await page.evaluate(() => fetch('https://example.com/').then(() => 'answered', () => 'refused'))).toBe('refused');
        expect(pastLoopback.take()).toEqual(['the page asked for https://example.com/']);
    });

    test('rejects and reports a server fetch made by /api/content/importURL', async ({ page, pastLoopback }) => {
        await testSetup.awaitST({ page });
        const status = await page.evaluate(async () => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const response = await fetch('/api/content/importURL', { method: 'POST', headers, body: JSON.stringify({ url: 'https://chub.ai/characters/someone/something' }) });
            return response.status;
        });
        expect(status).not.toBe(200);
        expect(pastLoopback.take()).toEqual(['the server asked for https://api.chub.ai']);
    });

    test('answers /api/horde/status and /api/horde/text-models as a working Horde without reporting', async ({ page, pastLoopback }) => {
        await testSetup.awaitST({ page });
        const answered = await page.evaluate(async () => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const status = await (await fetch('/api/horde/status', { method: 'POST', headers })).json();
            const models = await (await fetch('/api/horde/text-models', { method: 'POST', headers, body: JSON.stringify({ force: true }) })).json();
            return { status, models: models.map((/** @type {{ name: string }} */ model) => model.name) };
        });
        expect(answered).toEqual({ status: { ok: true }, models: [HORDE_MODEL] });
        expect(pastLoopback.take()).toEqual([]);
    });
});
