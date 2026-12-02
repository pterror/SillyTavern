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
    for (const layout of [0, 1, 2]) {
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
    }
});

test('saved editing, action menu and mobile input choices survive reload', async ({ page }) => {
    await page.locator('#user-settings-button .drawer-toggle').click();
    await page.locator('#click_to_edit').check();
    await page.locator('#expandMessageActions').check();
    await page.locator('#compact_input_area').uncheck();
    for (const key of ['click_to_edit', 'expand_message_actions', 'compact_input_area']) {
        await awaitPowerUserSettingStored(page, key);
    }
    await page.reload();
    await testSetup.awaitST({ page });
    await expect(page.locator('body')).toHaveClass(/expandMessageActions/);
    await expect(page.locator('#send_form')).not.toHaveClass(/compact/);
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
    const saved = page.waitForResponse(response => response.url().endsWith('/api/settings/state') && response.ok() && response.request().postDataJSON()?.name === 'power_user.aux_field');
    await page.locator('#aux_field').selectOption('creator');
    await saved;
    const fadeSaved = page.waitForResponse(response => response.url().endsWith('/api/settings/state') && response.ok() && response.request().postDataJSON()?.name === 'power_user.stream_fade_in');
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
