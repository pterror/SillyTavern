import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

// Chat completion's quick edits of the main and post-history prompts are views of the system prompt's content and
// post-history instructions, which both modes read.
async function setup(page) {
    await testSetup.awaitST({ page });
    await page.locator('#leftNavDrawerIcon').click();
    await page.evaluate(() => window['$']('#main_api').val('openai').trigger('change'));
    await page.evaluate(async () => (await import('/script.js')).saveSettings('main_api'));
    await page.locator('.inline-drawer-toggle', { hasText: 'Quick Prompts Edit' }).first().click();
    await expect(page.locator('#main_prompt_quick_edit_textarea + .text_box')).toBeVisible();
    return page.locator('#main_prompt_quick_edit_textarea');
}
async function type(area, value) {
    await area.evaluate((element, value) => window['$'](element).val(value).trigger('input'), value);
}
const savedSysprompt = page => page.evaluate(async () => {
    const headers = window['stTest'].context().getRequestHeaders();
    const settingsReply = await (await fetch('/api/settings/get', { method: 'POST', headers, body: '{}' })).json();
    return JSON.parse(settingsReply.settings).power_user.sysprompt;
});

test('saves nothing on a quick-edit blur without a change', async ({ page }) => {
    const area = await setup(page);
    const before = await area.inputValue();
    const saves = [];
    page.on('request', request => {
        if (request.method() === 'POST' && /\/api\/settings\/save(-partial)?$/.test(request.url())) saves.push(request.url());
    });
    await area.evaluate(element => element.dispatchEvent(new FocusEvent('blur')));
    // A no-op must stay quiet through the settings-save debounce.
    // eslint-disable-next-line playwright/no-wait-for-timeout
    await page.waitForTimeout(1500);
    expect(saves).toEqual([]);
    await expect(area).toHaveValue(before);
});

test('the main prompt\'s quick edit writes the system prompt', async ({ page }) => {
    const area = await setup(page);
    const value = `${await area.inputValue()} quick edit`;
    await type(area, value);
    await expect(page.locator('#sysprompt_content')).toHaveValue(value);
    await expect.poll(async () => (await savedSysprompt(page)).content).toBe(value);
});

test('the main prompt\'s quick edit leaves the post-history instructions alone', async ({ page }) => {
    const area = await setup(page);
    const postHistory = page.locator('#jailbreak_prompt_quick_edit_textarea');
    const original = await postHistory.inputValue();
    await type(area, `${await area.inputValue()} changed`);
    await expect(postHistory).toHaveValue(original);
    await expect(page.locator('#sysprompt_post_history')).toHaveValue(original);
});
