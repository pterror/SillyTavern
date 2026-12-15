import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';
import { connectLlamaCpp, startLlamaCpp } from './llamacpp-mock.js';

test('a one-line context template stops the reply at a newline, and switched off no longer does', async ({ page }) => {
    const model = await startLlamaCpp();
    try {
        await testSetup.awaitST({ page });
        await page.evaluate(async () => {
            // @ts-ignore
            await stTest.context().openCharacterChat('default_Seraphina.png');
        });
        await connectLlamaCpp(page, model.url);
        const stopsSent = async (/** @type {boolean} */ oneLine) => {
            // The template's control sits in the closed Advanced Formatting drawer.
            await page.evaluate((on) => window['$']('#context_single_line').prop('checked', on).trigger('input').trigger('change'), oneLine);
            const before = model.log.length;
            await page.evaluate(async () => {
                // @ts-ignore
                await stTest.context().generateQuietPrompt({ quietPrompt: 'Say hi.' });
            });
            return model.log.slice(before).find(entry => entry.url.startsWith('/completion'))?.body.stop;
        };
        expect(await stopsSent(true)).toContain('\n');
        expect(await stopsSent(false)).not.toContain('\n');
    } finally {
        await model.close();
    }
});
