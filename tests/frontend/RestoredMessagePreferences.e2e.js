import { test, expect } from './fixtures.js';
import { testSetup, awaitPowerUserSettingStored } from './frontent-test-utils.js';

test.beforeEach(testSetup.awaitST);

test('message information stays visible in every chat layout, independently of avatars', async ({ page }) => {
    await page.evaluate(async () => {
        // @ts-ignore
        await stTest.context().openCharacterChat('default_Seraphina.png');
    });
    const message = page.locator('#chat .mes[mesid="0"]');
    await expect(message).toBeVisible();
    for (const layout of ['flat', 'bubbles', 'document']) {
        await page.evaluate(async layout => {
            const { power_user, applyPowerUserSettings } = await import('/scripts/power-user.js');
            const { chat } = await import('/scripts/chat-state.js');
            const { tokenCountTextHash } = await import('/scripts/token-count-text.js');
            const { updateMessageElement } = await import('/script.js');
            power_user.chat_display = layout;
            applyPowerUserSettings();
            const message = chat[0];
            message.send_date = new Date().toISOString();
            message.gen_started = new Date(Date.now() - 1500);
            message.gen_finished = new Date();
            message.extra = { ...message.extra, api: 'openai', model: 'test', token_count: 42 };
            message.extra.token_count_hash = tokenCountTextHash(message.extra, message.mes);
            updateMessageElement(message, { messageId: 0, messageElement: window['$']('#chat .mes[mesid="0"]') });
        }, layout);
        await expect(message.locator('.mesIDDisplay')).toBeVisible();
        await expect(message.locator('.mesIDDisplay')).toHaveText('#0');
        await expect(message.locator('.timestamp')).toBeVisible();
        await expect(message.locator('.timestamp')).not.toBeEmpty();
        await expect(message.locator('.mes_timer')).toBeVisible();
        await expect(message.locator('.mes_timer')).toContainText('s');
        await expect(message.locator('.tokenCounterDisplay')).toBeVisible();
        await expect(message.locator('.tokenCounterDisplay')).toContainText('42t');
        await expect(message.locator('.timestamp-icon')).toBeVisible();
        await expect(message.locator('.timestamp-icon title')).toHaveText('openai - test');
    }
});

test('the timestamp tooltip shows the full date and time, apart from the API and model', async ({ page }) => {
    await page.evaluate(async () => {
        // @ts-ignore
        await stTest.context().openCharacterChat('default_Seraphina.png');
    });
    const message = page.locator('#chat .mes[mesid="0"]');
    await expect(message).toBeVisible();
    const expected = await page.evaluate(async () => {
        const { chat } = await import('/scripts/chat-state.js');
        const { timestampToMoment } = await import('/scripts/utils.js');
        const { updateMessageElement } = await import('/script.js');
        const message = chat[0];
        message.send_date = '2024-03-05T14:07:09.000Z';
        message.extra = { ...message.extra, api: 'openai', model: 'test' };
        updateMessageElement(message, { messageId: 0, messageElement: window['$']('#chat .mes[mesid="0"]') });
        return timestampToMoment(message.send_date).format('LLLL');
    });
    const timestamp = message.locator('.timestamp');
    await expect(timestamp).toHaveAttribute('title', expected);
    expect(expected).toContain('2024');
    expect(expected).not.toContain('openai');
    await expect(message.locator('.timestamp-icon title')).toHaveText('openai - test');
});

test('keeps compact mobile input and click-to-edit alongside a saved action menu preference', async ({ page }) => {
    await page.locator('#user-settings-button .drawer-toggle').click();
    await page.locator('#expandMessageActions').check();
    await awaitPowerUserSettingStored(page, 'expand_message_actions');
    await page.reload();
    await testSetup.awaitST({ page });
    await expect(page.locator('body')).toHaveClass(/expandMessageActions/);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('#leftSendForm')).toHaveCSS('flex-wrap', 'nowrap');
    await expect(page.locator('#rightSendForm')).toHaveCSS('flex-wrap', 'nowrap');
    await page.evaluate(async () => {
        // @ts-ignore
        await stTest.context().openCharacterChat('default_Seraphina.png');
    });
    const message = page.locator('#chat .mes[mesid="0"]');
    await expect(message.locator('.extraMesButtons')).toBeVisible();
    await expect(message.locator('.extraMesButtonsHint')).toBeHidden();
    await message.locator('.mes_text p').first().click();
    await expect(message.locator('.mes_editor')).toBeVisible();
});

test('creator subtitle and stream fade preferences are read again after reload', async ({ page }) => {
    await page.locator('#user-settings-button .drawer-toggle').click();
    const saved = page.waitForResponse(response => response.url().endsWith('/api/settings/state') && response.ok() && response.request().postDataJSON()?.name === 'aux_field');
    await page.locator('#aux_field').selectOption('creator');
    await saved;
    const fadeSaved = page.waitForResponse(response => response.url().endsWith('/api/settings/state') && response.ok() && response.request().postDataJSON()?.name === 'stream_fade_in');
    await page.locator('#stream_fade_in').check();
    await fadeSaved;
    await page.reload();
    await testSetup.awaitST({ page });
    expect(await page.evaluate(async () => {
        const { auxiliaryField, streamFadesIn } = await import('/scripts/power-user.js');
        return { subtitle: auxiliaryField(), fade: streamFadesIn() };
    })).toEqual({ subtitle: 'creator', fade: true });
});


test('reveals message actions on hover without clipping them on a narrow screen', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(async () => {
        const { power_user, applyPowerUserSettings } = await import('/scripts/power-user.js');
        power_user.expand_message_actions = false;
        applyPowerUserSettings();
        // @ts-ignore
        await stTest.context().openCharacterChat('default_Seraphina.png');
    });
    const message = page.locator('#chat .mes[mesid="0"]');
    await page.mouse.move(0, 0);
    await expect(message.locator('.extraMesButtons')).toBeHidden();
    await message.locator('.mes_text').hover();
    await expect(message.locator('.extraMesButtons')).toBeVisible();
    await expect(message.locator('.extraMesButtonsHint')).toBeHidden();
    for (const action of ['.mes_copy', '.mes_embed', '.mes_bookmark_add']) {
        const button = message.locator(action);
        await expect(button).toBeVisible();
        const box = await button.boundingBox();
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(390);
    }
    await page.mouse.move(0, 0);
    await expect(message.locator('.extraMesButtons')).toBeHidden();
});
