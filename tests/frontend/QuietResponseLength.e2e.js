import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';
import { connectLlamaCpp, createCharacter, openCharacter, startLlamaCpp } from './llamacpp-mock.js';
import { connectOpenAICompat, startOpenAICompat } from './openai-mock.js';

test('requests the response length and leaves the setting alone', async ({ page }) => {
    const llama = await startLlamaCpp();
    try {
        await testSetup.awaitST({ page });
        await connectLlamaCpp(page, llama.url);
        const avatar = await createCharacter(page, `QuietLength-${Date.now()}`);
        await openCharacter(page, avatar);
        const before = await page.evaluate(async () => (await import('/scripts/generation-params.js')).amount_gen);
        const quietLength = before + 7;
        await page.evaluate(async (responseLength) => {
            // @ts-ignore
            await stTest.context().generateQuietPrompt({ quietPrompt: 'Say hi.', responseLength });
        }, quietLength);
        const completion = llama.log.filter(entry => entry.url.startsWith('/completion')).at(-1);
        expect(completion?.body.n_predict).toBe(quietLength);
        expect(await page.evaluate(async () => (await import('/scripts/generation-params.js')).amount_gen)).toBe(before);
    } finally {
        await llama.close();
    }
});

test('sets max_tokens from the quiet prompt over chat completion', async ({ page }) => {
    const mock = await startOpenAICompat();
    try {
        await testSetup.awaitST({ page });
        await connectOpenAICompat(page, mock.url);
        const avatar = await createCharacter(page, `QuietLengthCC-${Date.now()}`);
        await openCharacter(page, avatar);
        // @ts-ignore
        const before = await page.evaluate(() => stTest.context().chatCompletionSettings.openai_max_tokens);
        const quietLength = before + 7;
        await page.evaluate(async (responseLength) => {
            // @ts-ignore
            await stTest.context().generateQuietPrompt({ quietPrompt: 'Say hi.', responseLength });
        }, quietLength);
        const completion = mock.log.filter(entry => entry.url.includes('/chat/completions')).at(-1);
        expect(completion?.body.max_tokens).toBe(quietLength);
        // @ts-ignore
        expect(await page.evaluate(() => stTest.context().chatCompletionSettings.openai_max_tokens)).toBe(before);
    } finally {
        await mock.close();
    }
});

test('flags skipped world info and author\'s note and forces the name', async ({ page }) => {
    const llama = await startLlamaCpp();
    try {
        await testSetup.awaitST({ page });
        await connectLlamaCpp(page, llama.url);
        const avatar = await createCharacter(page, `QuietSkip-${Date.now()}`);
        await openCharacter(page, avatar);
        const sent = page.waitForRequest(request => request.url().endsWith('/api/generation/generate'));
        await page.evaluate(async () => {
            // @ts-ignore
            await stTest.context().generateQuietPrompt({ quietPrompt: 'Say hi.', skipWIAN: true });
        });
        const body = JSON.parse((await sent).postData() ?? '{}');
        expect(body.skip_wian).toBe(true);
        expect(body.force_name2).toBe(true);
    } finally {
        await llama.close();
    }
});
