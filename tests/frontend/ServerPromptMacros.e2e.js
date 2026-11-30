import { test, expect } from './fixtures.js';
import { testSetup, chatBox } from './frontent-test-utils.js';
import { startLlamaCpp, connectLlamaCpp, openCharacter } from './llamacpp-mock.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/** @type {Awaited<ReturnType<typeof startLlamaCpp>>} */
let llama;

test.beforeEach(async ({ page }) => {
    llama = await startLlamaCpp();
    await testSetup.awaitST({ page });
});

test.afterEach(async () => {
    await llama.close();
});

test('fills macros, settings and page facts into a server-built prompt', async ({ page }) => {
    await connectLlamaCpp(page, llama.url);
    const description = 'Mood {{reverse::ynnus}}; ctx {{maxContext}}; gen {{lastGenerationType}}; '
        + '{{if {{reverse::ynnus}}}}shown{{/if}}; pick {{pick::a::b::c::d::e::f}}.';
    const avatar = await page.evaluate(async (description) => {
        // @ts-ignore
        const context = stTest.context();
        const form = new FormData();
        form.set('ch_name', 'Macro prompt');
        form.set('first_mes', 'Hello.');
        form.set('description', description);
        const response = await fetch('/api/characters/create', { method: 'POST', headers: context.getRequestHeaders({ omitContentType: true }), body: form });
        return (await response.text()).trim();
    }, description);
    await openCharacter(page, avatar);

    const expected = (await page.evaluate(async (description) => {
        const { substituteParams } = await import('/script.js');
        return substituteParams(description);
    }, description)).replace('gen ;', 'gen normal;');
    expect(expected).toContain('Mood sunny');
    expect(expected).toContain('shown');

    await chatBox(page).fill('Hi there');
    await chatBox(page).press('Enter');
    await expect.poll(() => llama.log.filter(entry => entry.url.startsWith('/completion')).length, { timeout: 20000 }).toBeGreaterThan(0);
    const prompt = String(llama.log.find(entry => entry.url.startsWith('/completion')).body.prompt);
    expect(prompt).toContain(expected);
});
