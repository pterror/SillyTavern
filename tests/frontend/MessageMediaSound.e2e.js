import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

/**
 * @param {import('@playwright/test').Page} page
 * @param {{ volume: number, autoplay: boolean }} settings
 */
async function sendAudio(page, settings) {
    return page.evaluate(async (settings) => {
        const { setViewState } = await import('/scripts/view-state.js');
        setViewState('power_user.media_volume', settings.volume);
        setViewState('power_user.media_autoplay', settings.autoplay);
        // @ts-ignore
        const ctx = stTest.context();
        await ctx.SlashCommandParser.commands['send'].callback({}, `<audio controls autoplay src="/sounds/message.mp3"></audio> ${Date.now()}`);
        return ctx.chat.length - 1;
    }, settings);
}

test('starts message audio at the user\'s volume and paused unless allowed', async ({ page }) => {
    await testSetup.awaitST({ page });
    await page.evaluate(async () => {
        // @ts-ignore
        await stTest.context().executeSlashCommandsWithOptions('/go Seraphina');
    });
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });

    const quiet = await sendAudio(page, { volume: 20, autoplay: false });
    const audio = page.locator(`#chat .mes[mesid="${quiet}"] .mes_text audio`);
    await expect(audio).toHaveCount(1);
    expect(await audio.getAttribute('autoplay')).toBeNull();
    await expect.poll(() => audio.evaluate(el => /** @type {HTMLMediaElement} */ (el).volume)).toBeCloseTo(0.2);

    const allowed = await sendAudio(page, { volume: 70, autoplay: true });
    const playing = page.locator(`#chat .mes[mesid="${allowed}"] .mes_text audio`);
    await expect(playing).toHaveCount(1);
    expect(await playing.getAttribute('autoplay')).not.toBeNull();
    await expect.poll(() => playing.evaluate(el => /** @type {HTMLMediaElement} */ (el).volume)).toBeCloseTo(0.7);
});
