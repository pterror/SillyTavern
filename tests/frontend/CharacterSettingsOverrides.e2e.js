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

test('keeps chat overrides local until OK', async ({ page }) => {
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

test('leaves the new chat unchanged by a dialog from an earlier chat', async ({ page }) => {
    await setup(page);
    await open(page);
    await edit(page, 'chat_scenario', 'Earlier chat only');
    await page.evaluate(async () => window['stTest'].context().executeSlashCommandsWithOptions('/go Alice'));
    const before = (await metadata(page)).scenario;
    await page.locator('dialog[open] .popup-button-ok').click();
    await expect(page.locator('.scenario_override')).toHaveCount(0);
    expect((await metadata(page)).scenario).toBe(before);
});
