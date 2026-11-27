import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';
import { openCharacter } from './llamacpp-mock.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

test.beforeEach(testSetup.awaitST);

const stamp = () => `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {string} greeting
 * @returns {Promise<string>}
 */
function createCharacter(page, name, greeting) {
    return page.evaluate(async ({ name, greeting }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders({ omitContentType: true });
        const form = new FormData();
        form.set('ch_name', name);
        form.set('first_mes', greeting);
        const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return (await response.text()).trim();
    }, { name, greeting });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} mesId
 * @returns {Promise<Record<string, any>>}
 */
function messageAt(page, mesId) {
    // @ts-ignore
    return page.evaluate(mesId => structuredClone(stTest.context().chat[mesId]), mesId);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function reopen(page, avatar) {
    await page.reload();
    await testSetup.awaitST({ page });
    await openCharacter(page, avatar);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} mesId
 * @param {string} typed added at the end of its text
 */
async function editAppending(page, mesId, typed) {
    const mes = page.locator(`#chat .mes[mesid="${mesId}"]`);
    await mes.locator('.mes_edit').dispatchEvent('click');
    await mes.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(typed);
    await mes.locator('.mes_edit_done').click();
    await expect(mes.locator('.cm-content')).toHaveCount(0);
}

test('keeps stored \\r\\n until an edit saves \\n', async ({ page }) => {
    const s = stamp();
    const avatar = await createCharacter(page, `Lines ${s}`, 'Hello.');
    await openCharacter(page, avatar);
    const written = 'One.\r\nTwo {{char}}.\r\nThree.';
    await page.evaluate(async (written) => {
        // @ts-ignore
        await stTest.context().SlashCommandParser.commands['send'].callback({}, written);
    }, written);
    const mes = page.locator('#chat .mes[mesid="1"]');
    await expect(mes.locator('.mes_text')).toContainText('Three.');
    await mes.locator('.mes_edit').click();
    await expect(mes.locator('.cm-content')).toBeVisible();
    await mes.locator('.mes_edit_done').click();
    await expect(mes.locator('.cm-content')).toHaveCount(0);
    await reopen(page, avatar);
    expect((await messageAt(page, 1)).mes).toBe(written);

    await editAppending(page, 1, ' Four.');
    await expect.poll(async () => (await messageAt(page, 1)).mes).toBe('One.\nTwo {{char}}.\nThree. Four.');
    await reopen(page, avatar);
    expect((await messageAt(page, 1)).mes).toBe('One.\nTwo {{char}}.\nThree. Four.');
});
