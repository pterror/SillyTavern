import { test, expect } from './fixtures.js';
import { beginWith, messagesIn, say, seraphina, testSetup } from './frontent-test-utils.js';
import { connectLlamaCpp, startLlamaCpp } from './llamacpp-mock.js';

test('context_single_line: adds "\\n" to the /completion stop strings only when checked', async ({ page }) => {
    const model = await startLlamaCpp();
    try {
        await testSetup.awaitST({ page });
        await connectLlamaCpp(page, model.url);
        await beginWith(page, [await seraphina(page)]);
        let replies = 0;
        const stopsSent = async (/** @type {boolean} */ oneLine) => {
            // #context_single_line is in the closed Advanced Formatting drawer, so set it through jQuery.
            await page.evaluate((on) => window['$']('#context_single_line').prop('checked', on).trigger('input').trigger('change'), oneLine);
            const before = model.log.length;
            await say(page, 'Say hi.');
            await expect(messagesIn(page).last()).toContainText(`Mock reply ${++replies}.`, { timeout: 20000 });
            return model.log.slice(before).find(entry => entry.url.startsWith('/completion'))?.body.stop;
        };
        expect(await stopsSent(true)).toContain('\n');
        expect(await stopsSent(false)).not.toContain('\n');
    } finally {
        await model.close();
    }
});
