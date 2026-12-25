import { test, expect } from './fixtures.js';
import { beginWith, createCharacters, say, testSetup } from './frontent-test-utils.js';
import { startLlamaCpp, connectLlamaCpp } from './llamacpp-mock.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

test('a prompt has names for {{char}}, {{user}} and {{group}}, and other macros as written', async ({ page }) => {
    const llama = await startLlamaCpp();
    try {
        await testSetup.awaitST({ page });
        await connectLlamaCpp(page, llama.url);
        const description = 'I am {{char}}, talking to {{ USER }} in {{group}}; mood {{reverse::ynnus}}{{#if a}}.{{/if}}';
        await beginWith(page, await createCharacters(page, ['Macro prompt'], { greetings: ['Hello.'], fields: { description } }));
        const user = await page.evaluate(async () => (await import('/scripts/app-selection-state.js')).name1);
        await say(page, 'Hi there');
        const completions = () => llama.log.filter(entry => entry.url.startsWith('/completion'));
        await expect.poll(() => completions().length, { timeout: 20000 }).toBeGreaterThan(0);
        expect(String(completions()[0].body.prompt)).toContain(`I am Macro prompt, talking to ${user} in Macro prompt; mood {{reverse::ynnus}}{{#if a}}.{{/if}}`);
    } finally {
        await llama.close();
    }
});
