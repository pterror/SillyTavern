import fs from 'node:fs';
import { test, expect } from './fixtures.js';
import { testSetup, windowTabs } from './frontent-test-utils.js';
import { connectLlamaCpp, createCharacter, startLlamaCpp } from './llamacpp-mock.js';

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').Locator} Locator */

/** @type {Awaited<ReturnType<typeof startLlamaCpp>>} */
let mock;

test.beforeEach(async ({ page }) => {
    mock = await startLlamaCpp({ reply: n => `Mock reply ${n}.` });
    await testSetup.awaitST({ page });
    await createCharacter(page, 'Mira', 'Hello, says Mira.');
    await connectLlamaCpp(page, mock.url, { streaming: true });
    const field = page.getByRole('combobox', { name: /Start New with/ }).filter({ visible: true });
    await field.fill('Mira');
    await page.getByRole('option', { name: 'Mira', exact: true }).filter({ visible: true }).click();
    await expect(page.getByRole('article').last()).toContainText('Hello, says Mira.');
});
test.afterEach(async () => {
    await mock.close();
});

/** @param {Page} page @param {string} name */
async function openPage(page, name) {
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox').filter({ visible: true }).last().fill(name);
    await page.getByRole('option', { name, exact: true }).first().click();
}

/** The prompt list on the Prompts page. @param {Page} page */
function promptsOf(page) {
    const tab = page.locator('.page-tab[data-page="settings-prompts"]').filter({ visible: true });
    const list = tab.getByRole('listbox', { name: 'Prompts' });
    return {
        tab,
        names: list.locator('[data-part=title]'),
        row: (/** @type {string} */ name) => list.getByRole('option').filter({ has: page.getByText(name, { exact: true }) }),
        undo: tab.locator('[data-setting="prompt/layout"]').getByRole('button', { name: 'Undo', exact: true }),
    };
}

/**
 * What the next reply would be sent; the page is on the Prompts page before and after.
 * @param {Page} page
 */
async function nextPrompt(page) {
    const toTab = (/** @type {string} */ name) => windowTabs(page).filter({ hasText: name }).first().click();
    await toTab('Mira');
    await page.locator('.page-tab[data-page=chat]').filter({ visible: true }).getByRole('button', { name: 'More', exact: true }).last().click();
    await page.getByRole('menuitem', { name: 'Next Prompt', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Next Prompt' }).filter({ visible: true });
    await expect(dialog).toContainText('Hello, says Mira.');
    const text = await dialog.innerText();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await toTab('Prompts');
    await expect(promptsOf(page).names.first()).toBeVisible();
    return text;
}

/** @param {Locator} row @returns {Promise<{ x: number, y: number }>} its middle, 40px from its start */
async function pointOf(row) {
    const box = await row.boundingBox();
    if (!box) throw new Error('not drawn');
    return { x: box.x + 40, y: box.y + box.height / 2 };
}

test('a prompt is added, moved, switched off, deleted and brought back, and the next prompt has it so', async ({ page }) => {
    await openPage(page, 'Prompts');
    const { tab, names, row, undo } = promptsOf(page);
    await tab.getByRole('button', { name: 'Add Prompt' }).click();
    await tab.getByRole('textbox', { name: 'Name', exact: true }).fill('Weather');
    await tab.getByRole('textbox', { name: 'Text', exact: true }).click();
    await page.keyboard.type('It is raining on {{char}}.');
    await tab.getByRole('heading', { name: 'Prompt list' }).click();
    await expect(names).toContainText(['Example Messages', 'Weather', 'Messages']);
    expect(await nextPrompt(page)).toContain('It is raining on Mira.');

    await row('Weather').scrollIntoViewIfNeeded();
    const [from, to] = [await pointOf(row('Weather')), await pointOf(row('Persona Description'))];
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 12 });
    await page.mouse.up();
    await expect(names).toContainText(['Persona Description', 'Weather', 'Char Description']);

    await row('Weather').click();
    await tab.getByRole('switch', { name: 'Enabled' }).click();
    await expect(row('Weather')).toContainText('Off');
    expect(await nextPrompt(page)).not.toContain('It is raining');
    await undo.click();
    await expect(row('Weather')).not.toContainText('Off');

    await tab.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(row('Weather')).toHaveCount(0);
    await undo.click();
    await expect(names).toContainText(['Persona Description', 'Weather', 'Char Description']);
    expect(await nextPrompt(page)).toContain('It is raining on Mira.');
});

test('a chat completion preset\'s prompts are imported, sent by text completion too, and come back from an export', async ({ page }) => {
    const upstream = {
        temperature: 0.7,
        prompts: [
            { identifier: 'main', name: 'Main Prompt', system_prompt: true, role: 'system', content: 'Write as {{char}}, in rhyme.' },
            { identifier: 'tide', name: 'Tide', role: 'system', content: 'The tide is out.', injection_position: 0 },
            { identifier: 'storm', name: 'Storm', role: 'system', content: 'A storm is coming.', injection_position: 0 },
        ],
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'tide', enabled: true }, { identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }, { identifier: 'storm', enabled: false }] }],
    };
    const presets = page.locator('.page-tab[data-page="presets"]').filter({ visible: true });
    const importFile = async (/** @type {string} */ name, /** @type {unknown} */ file) => {
        const chooser = page.waitForEvent('filechooser');
        await presets.getByRole('button', { name: 'Import preset', exact: true }).click();
        await (await chooser).setFiles({ name: `${name}.json`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
        await presets.getByRole('listbox', { name: 'Presets', exact: true }).getByRole('option', { name }).click();
    };
    const exported = async () => {
        const downloaded = page.waitForEvent('download');
        await presets.getByRole('button', { name: 'Export', exact: true }).click();
        return JSON.parse(fs.readFileSync(await (await downloaded).path(), 'utf8'));
    };
    await openPage(page, 'Presets');
    await importFile('Rhymes', upstream);
    await expect(presets.getByText('Char Description: not in the prompt order, so it is sent last')).toBeVisible();
    const on = presets.getByRole('switch', { name: /^Active:/ });
    await on.click();
    await expect(on).toBeChecked();

    await openPage(page, 'Prompts');
    const { names, row } = promptsOf(page);
    await expect(names).toContainText(['Tide', 'System Prompt', 'Messages', 'Storm']);
    await expect(row('Storm')).toContainText('Off');
    const prompt = await nextPrompt(page);
    expect(prompt).toMatch(/The tide is out\.\s+Write as Mira, in rhyme\./);
    expect(prompt).not.toContain('A storm is coming.');

    await windowTabs(page).filter({ hasText: 'Presets' }).click();
    const first = await exported();
    await importFile('Rhymes again', { ...first, name: 'Rhymes again' });
    await expect.poll(async () => (await exported()).settings).toEqual(first.settings);
});

test.describe('on a phone', () => {
    test.use({ hasTouch: true, viewport: { width: 390, height: 800 } });

    test('a prompt is moved with a finger', async ({ page }) => {
        await openPage(page, 'Prompts');
        const { names, row } = promptsOf(page);
        await row('System Prompt').scrollIntoViewIfNeeded();
        const from = { ...await pointOf(row('Scenario')), x: await row('Scenario').evaluate(element => element.getBoundingClientRect().x + 10) };
        const to = await pointOf(row('System Prompt'));
        const cdp = await page.context().newCDPSession(page);
        const touch = (/** @type {'touchStart' | 'touchMove'} */ type, /** @type {number} */ y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: [{ x: from.x, y }] });
        await touch('touchStart', from.y);
        for (let i = 1; i <= 10; i++) await touch('touchMove', from.y + ((to.y - from.y) * i) / 10);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await expect(names).toContainText(['System Prompt', 'Scenario', 'Author’s Note (after)']);
    });
});
