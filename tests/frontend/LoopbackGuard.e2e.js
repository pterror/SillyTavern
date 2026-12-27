import { test, expect } from './fixtures.js';
import { connectWith, testSetup } from './frontent-test-utils.js';

test.describe('loopback guard', () => {
    test('rejects and reports a page fetch to a non-loopback host', async ({ page, pastLoopback }) => {
        await testSetup.awaitST({ page });
        expect(await page.evaluate(() => fetch('https://example.com/').then(() => 'answered', () => 'refused'))).toBe('refused');
        expect(pastLoopback.take()).toEqual(['the page asked for https://example.com/']);
    });

    test('rejects and reports a server fetch made by characters.download', async ({ page, pastLoopback }) => {
        await testSetup.awaitST({ page });
        const status = await page.evaluate(async () => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const response = await fetch('/api/ui/characters.download', { method: 'POST', headers, body: JSON.stringify({ sources: ['https://chub.ai/characters/someone/something'], tags: [] }) });
            return response.status;
        });
        expect(status).toBe(200);
        const asked = /** @type {string[]} */ ([]);
        await expect.poll(() => asked.push(...pastLoopback.take()) && asked).toEqual(['the server asked for https://api.chub.ai']);
    });

    test('answers the AI Horde connection check as a working Horde without reporting', async ({ page, pastLoopback }) => {
        await testSetup.awaitST({ page });
        await connectWith(page, { main_api: 'koboldhorde' });
        expect(pastLoopback.take()).toEqual([]);
    });
});
