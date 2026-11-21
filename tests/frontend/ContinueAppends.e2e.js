import { test, expect } from './fixtures.js';
import { testSetup, chatBox } from './frontent-test-utils.js';
import { startLlamaCpp, createCharacter, openCharacter, connectLlamaCpp } from './llamacpp-mock.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

const PARTIAL = 'The cat sat';
const CONTINUATION = ' on the mat and then it slept for a long while.';

/** @param {import('@playwright/test').Page} page */
function replyText(page) {
    return page.locator('#chat .mes[mesid="2"] .mes_text');
}

/**
 * A chat whose last message is the reply PARTIAL, with the next completion answering CONTINUATION
 * @param {import('@playwright/test').Page} page
 * @param {boolean} streaming
 */
async function chatEndingInPartial(page, streaming) {
    const replies = [PARTIAL, CONTINUATION];
    const mock = await startLlamaCpp({ reply: n => replies[n - 1] ?? '', pieceDelayMs: streaming ? 150 : 0 });
    await testSetup.awaitST({ page });
    const avatar = await createCharacter(page, `Continue-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
    await openCharacter(page, avatar);
    await connectLlamaCpp(page, mock.url);
    await page.evaluate(async (streaming) => {
        // @ts-ignore
        stTest.context().textCompletionSettings.streaming = streaming;
        await (await import('/script.js')).saveSettings('textgenerationwebui_settings');
    }, streaming);
    await chatBox(page).fill('Hi.');
    await page.locator('#send_but').click();
    await expect(replyText(page)).toHaveText(PARTIAL, { timeout: 30000 });
    await expect(page.locator('#send_but')).toBeVisible({ timeout: 30000 });
    return { mock, avatar };
}

/** @param {import('@playwright/test').Page} page */
function continueReply(page) {
    // @ts-ignore
    return page.evaluate(async () => String(await stTest.context().generate('continue')));
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {Awaited<ReturnType<typeof chatEndingInPartial>>} chat
 */
async function expectContinuedEverywhere(page, { mock, avatar }) {
    const completions = mock.log.filter(entry => entry.url === '/completion');
    expect(completions).toHaveLength(2);
    expect(completions[1].body.prompt.endsWith(`: ${PARTIAL}`)).toBe(true);
    await expect(replyText(page)).toHaveText(PARTIAL + CONTINUATION);
    // @ts-ignore
    expect(await page.evaluate(() => stTest.context().chat[2].mes)).toBe(PARTIAL + CONTINUATION);

    await page.reload();
    await testSetup.awaitST({ page });
    await openCharacter(page, avatar);
    await expect(replyText(page)).toHaveText(PARTIAL + CONTINUATION, { timeout: 10000 });
    // @ts-ignore
    expect(await page.evaluate(() => stTest.context().chat[2].mes)).toBe(PARTIAL + CONTINUATION);
}

test.describe('continuing a reply gives the reply followed by its continuation', () => {
    test('streamed: shown so while it streams, and after', async ({ page }) => {
        const chat = await chatEndingInPartial(page, true);
        try {
            let finished = false;
            const done = continueReply(page).finally(() => { finished = true; });
            await expect.poll(async () => {
                const shown = await replyText(page).textContent();
                return finished ? 'the continuation finished streaming first' : (shown?.includes(' on the') ? shown : null);
            }, { timeout: 30000, intervals: [50] }).toMatch(new RegExp(`^${PARTIAL} on the`));
            expect(await done).toBe(PARTIAL + CONTINUATION);
            await expectContinuedEverywhere(page, chat);
        } finally {
            await chat.mock.close();
        }
    });

    test('not streamed', async ({ page }) => {
        const chat = await chatEndingInPartial(page, false);
        try {
            expect(await continueReply(page)).toBe(PARTIAL + CONTINUATION);
            await expectContinuedEverywhere(page, chat);
        } finally {
            await chat.mock.close();
        }
    });
});
