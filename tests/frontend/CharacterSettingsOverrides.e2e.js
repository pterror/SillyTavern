import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer } from './frontent-test-utils.js';

async function setup(page) {
    await testSetup.awaitST({ page });
    await page.evaluate(async () => {
        // @ts-ignore
        await stTest.context().executeSlashCommandsWithOptions('/go Seraphina');
    });
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
    await openCharacterManagementDrawer(page);
}
const metadata = page => page.evaluate(() => window['stTest'].context().chatMetadata);
async function open(page) {
    await page.evaluate(async () => { void (await import('/script.js')).setCharacterSettingsOverrides(); });
    await expect(page.locator('dialog[open] .scenario_override')).toBeVisible();
}
async function edit(page, field, text) {
    const box = page.locator(`.scenario_override .${field}`);
    await box.getByRole('button', { name: 'Edit', exact: true }).click();
    await box.locator('.cm-content').fill(text);
    await box.getByRole('button', { name: 'Confirm', exact: true }).click();
}

test('chat overrides stay local until OK and Escape discards them', async ({ page }) => {
    await setup(page);
    const before = (await metadata(page)).scenario;
    await open(page);
    await edit(page, 'chat_scenario', 'Discarded scenario.');
    expect((await metadata(page)).scenario).toBe(before);
    await page.keyboard.press('Escape');
    await expect(page.locator('.popup .chat_scenario')).toHaveCount(0);
    expect((await metadata(page)).scenario).toBe(before);

    await open(page);
    await edit(page, 'chat_scenario', 'Kept scenario.');
    const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/chats/metadata' && response.ok());
    await page.locator('.popup .popup-button-ok').click();
    await saved;
    await expect.poll(async () => (await metadata(page)).scenario).toBe('Kept scenario.');
    await testSetup.awaitST({ page });
    await page.evaluate(async () => window['stTest'].context().executeSlashCommandsWithOptions('/go Seraphina'));
    await expect.poll(async () => (await metadata(page)).scenario).toBe('Kept scenario.');
});

test('expanded override editing shares the inline draft and restores only its own dialog', async ({ page }) => {
    await setup(page);
    await open(page);
    const section = page.locator('section[aria-label="Scenario"]');
    await section.getByRole('button', { name: 'Edit', exact: true }).click();
    await section.locator('.cm-content').fill('Inline draft');
    await section.getByRole('button', { name: 'Expand the editor', exact: true }).click();
    const expanded = page.locator('.expanded_editor .cm-content');
    await expect(expanded).toHaveText('Inline draft');
    await expanded.fill('Expanded draft');
    await page.keyboard.press('Escape');
    await expect(page.locator('.expanded_editor')).toHaveCount(0);
    await expect(page.locator('.scenario_override')).toBeVisible();
    await expect(section.locator('.cm-content')).toHaveText('Expanded draft');
    await section.getByRole('button', { name: 'Confirm', exact: true }).click();
    await page.locator('dialog[open] .popup-button-ok').click();
    await expect.poll(async () => (await metadata(page)).scenario).toBe('Expanded draft');
});

test('remove confirmation clears drafts and cancelling the outer dialog preserves saved overrides', async ({ page }) => {
    await setup(page);
    const before = (await metadata(page)).scenario;
    await open(page);
    await edit(page, 'chat_scenario', 'Draft');
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await page.locator('dialog[open]').last().getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.locator('.chat_scenario .text_box_view')).toHaveText('Draft');
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await page.locator('dialog[open]').last().getByRole('button', { name: 'OK', exact: true }).click();
    await expect(page.locator('.chat_scenario .text_box_view')).toHaveClass(/field_preview_empty/);
    await page.locator('dialog[open] .popup-button-cancel').click();
    expect((await metadata(page)).scenario).toBe(before);
});

test('confirming a dialog opened for an earlier chat cannot change the new chat', async ({ page }) => {
    await setup(page);
    await open(page);
    await edit(page, 'chat_scenario', 'Earlier chat only');
    await page.evaluate(async () => window['stTest'].context().executeSlashCommandsWithOptions('/go Alice'));
    const before = (await metadata(page)).scenario;
    await page.locator('dialog[open] .popup-button-ok').click();
    await expect(page.locator('.scenario_override')).toHaveCount(0);
    expect((await metadata(page)).scenario).toBe(before);
});
