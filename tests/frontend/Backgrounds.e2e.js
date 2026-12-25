import { test, expect } from './fixtures.js';
import { createCharacters, goToLine, testSetup, windowTabs, newTabButton } from './frontent-test-utils.js';
import { connectLlamaCpp, startLlamaCpp } from './llamacpp-mock.js';

/** @param {import('@playwright/test').Page} page */
const backgroundsPage = page => page.locator('.page-tab[data-page="backgrounds"]:not([hidden])');

/** @param {import('@playwright/test').Page} page */
const tabs = windowTabs;

/**
 * Clicks a group's New tab; the new empty tab resolves background/name at user level.
 * @param {import('@playwright/test').Page} page
 */
const newTab = page => newTabButton(page).click();

/** @param {import('@playwright/test').Page} page */
const library = page => backgroundsPage(page).getByRole('grid', { name: 'Library', exact: true });

/**
 * Runs page.open.backgrounds from #rail.
 * @param {import('@playwright/test').Page} page
 */
async function openPage(page) {
    await page.locator('#rail [data-command="page.open.backgrounds"]').click();
    await expect(library(page).locator('[data-item]').first()).toBeVisible();
}

/**
 * The library's cell of `file`; the grid draws only the rows in view.
 * @param {import('@playwright/test').Page} page
 * @param {string} file
 */
const systemThumb = (page, file) => library(page).locator(`[data-item="${file}"]`);

/** @param {import('@playwright/test').Page} page */
const currentBackground = page => page.locator('#bg1').evaluate(el => decodeURIComponent(el.style.backgroundImage));

/**
 * @param {import('@playwright/test').Page} page
 * @param {string[]} [besides]
 */
async function anotherBackground(page, besides = []) {
    const files = await library(page).locator('[data-item]:not([aria-current])').evaluateAll(els => els.map(el => el.getAttribute('data-item')));
    const file = files.find(f => f && !f.startsWith('_') && !besides.includes(f));
    if (!file) throw new Error('No other background to pick');
    return file;
}

/**
 * Opens the menu of `thumb`'s item (the "More" cell after it) and presses `action`.
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} thumb
 * @param {string} action
 */
async function thumbAction(page, thumb, action) {
    await thumb.locator('xpath=following-sibling::*[1]').click();
    await page.getByRole('menu').getByRole('menuitem', { name: action, exact: true }).click();
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });

/**
 * Opens the select `name` and picks `option`.
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {string} option
 */
async function choose(page, name, option) {
    const box = backgroundsPage(page).getByRole('combobox', { name, exact: true });
    await box.click();
    await page.locator(`[id="${await box.getAttribute('aria-controls')}"]`).getByRole('option', { name: option, exact: true }).click();
}

/**
 * Creates a character and goes to a line with it.
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
async function openNewChat(page, name) {
    await goToLine(page, await createCharacters(page, [name], { greetings: ['Hello.'] }), [{ text: 'Where are we?' }]);
}

/**
 * Writes background/name at `level` via /api/settings/state, as legacy settings writes do.
 * @param {import('@playwright/test').Page} page
 * @param {string} level
 * @param {string} file
 */
async function stateBackground(page, level, file) {
    await page.evaluate(async ({ level, file }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const response = await fetch('/api/settings/state', { method: 'POST', headers, body: JSON.stringify({ name: 'background/name', value: file, level }) });
        if (!response.ok) throw new Error(`state failed: ${response.status} ${await response.text()}`);
    }, { level, file });
}

/**
 * Moves the page's upper level thumb to `level`, one of the stops of its level range.
 * @param {import('@playwright/test').Page} page
 * @param {string} level
 */
async function topHandleAt(page, level) {
    const range = backgroundsPage(page).locator('[data-kit="level-range"]');
    const levels = await range.locator('[data-stop]').evaluateAll(stops => stops.map(stop => stop.getAttribute('data-stop')));
    const position = levels.indexOf(level);
    expect(position, `${level} among ${levels}`).not.toBe(-1);
    const thumb = range.getByRole('slider', { name: 'Narrowest level', exact: true });
    const now = Number(await thumb.getAttribute('aria-valuenow'));
    await thumb.focus();
    // Each step is sent on its own; the next waits until the server has taken it (the range is no longer busy).
    for (let step = now; step !== position;) {
        await thumb.press(position > step ? 'ArrowRight' : 'ArrowLeft');
        step += Math.sign(position - step);
        await expect(thumb).toHaveAttribute('aria-valuenow', String(step));
        await expect(range).not.toHaveAttribute('aria-busy', 'true');
    }
    await expect(thumb).toHaveAttribute('aria-valuenow', String(position));
}

test.describe('Backgrounds page', () => {
    test.beforeEach(testSetup.awaitST);

    test('picked background reaches #bg1 in other windows and after reload', async ({ page }) => {
        await openPage(page);
        const file = await anotherBackground(page);
        await systemThumb(page, file).click();
        await expect(systemThumb(page, file)).toHaveAttribute('aria-current', 'true');
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${file}`);

        const other = await page.context().newPage();
        await testSetup.awaitST({ page: other });
        await expect.poll(() => currentBackground(other)).toContain(`backgrounds/${file}`);

        const next = await anotherBackground(page);
        await systemThumb(page, next).click();
        await expect.poll(() => currentBackground(other), { timeout: 10000 }).toContain(`backgrounds/${next}`);
        await other.close();

        await page.reload();
        await testSetup.awaitST({ page });
        await expect(backgroundsPage(page)).toBeVisible();
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${next}`);
    });

    test('page.open.backgrounds reuses one tab and targets the last chat tab', async ({ page }) => {
        await openNewChat(page, 'Backdrop');
        await openPage(page);
        const pageTab = tabs(page).filter({ hasText: /^Backgrounds$/ });
        await expect(pageTab).toHaveAttribute('aria-selected', 'true');
        await expect(backgroundsPage(page).getByRole('combobox', { name: 'For the tab', exact: true })).toHaveValue(/Backdrop/);

        await tabs(page).first().click();
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
        await openPage(page);
        await expect(tabs(page).filter({ hasText: 'Backgrounds' })).toHaveCount(1);
        await expect(pageTab).toHaveAttribute('aria-selected', 'true');
        await expect(backgroundsPage(page).getByRole('combobox', { name: 'For the tab', exact: true })).toHaveValue(/Backdrop/);
    });

    test('#bg1 follows the background/name the active tab resolves', async ({ page }) => {
        await openPage(page);
        const own = await anotherBackground(page);
        await systemThumb(page, own).click();
        const chats = await anotherBackground(page, [own]);

        await openNewChat(page, 'Scenery');
        await stateBackground(page, 'here', chats);
        await page.reload();
        await testSetup.awaitST({ page });
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${chats}`);

        await newTab(page);
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${own}`);

        await tabs(page).filter({ hasText: 'Scenery' }).click();
        await expect(tabs(page).filter({ hasText: 'Scenery' })).toHaveAttribute('aria-selected', 'true');
        await openPage(page);
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${chats}`);
        // The page's level range stops at user, so it shows the user-level value, not the chat's.
        await expect(systemThumb(page, own)).toHaveAttribute('aria-current', 'true');
    });

    test('Unset background clears a chat-level background/name', async ({ page }) => {
        await openPage(page);
        const own = await anotherBackground(page);
        await systemThumb(page, own).click();
        await expect(systemThumb(page, own)).toHaveAttribute('aria-current', 'true');
        const chats = await anotherBackground(page, [own]);

        await openNewChat(page, 'Backstage');
        await stateBackground(page, 'here', chats);
        const chatTab = tabs(page).filter({ hasText: 'Backstage' }).first();
        await chatTab.click();
        await expect(chatTab).toHaveAttribute('aria-selected', 'true');
        await openPage(page);
        await expect(backgroundsPage(page).getByRole('button', { name: 'Unset background', exact: true })).toBeVisible();
        await expect(systemThumb(page, own)).toHaveAttribute('aria-current', 'true');
        await topHandleAt(page, 'here');
        await expect(systemThumb(page, chats)).toHaveAttribute('aria-current', 'true');
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${chats}`);

        const picked = await anotherBackground(page, [own, chats]);
        await systemThumb(page, picked).click();
        await expect(systemThumb(page, picked)).toHaveAttribute('aria-current', 'true');
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${picked}`);

        await backgroundsPage(page).getByRole('button', { name: 'Unset background', exact: true }).click();
        await expect(systemThumb(page, own)).toHaveAttribute('aria-current', 'true');
        await expect(backgroundsPage(page).getByRole('button', { name: 'Unset background', exact: true })).toBeHidden();
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${own}`);
        await page.reload();
        await testSetup.awaitST({ page });
        await chatTab.click();
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${own}`);
    });

    test('pick writes background/name at the top of the level range', async ({ page }) => {
        await openPage(page);
        const own = await anotherBackground(page);
        await systemThumb(page, own).click();
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${own}`);

        await openNewChat(page, 'Stage');
        const chatTab = tabs(page).filter({ hasText: 'Stage' }).first();
        await chatTab.click();
        await expect(chatTab).toHaveAttribute('aria-selected', 'true');
        await openPage(page);
        await topHandleAt(page, 'character');
        const characters = await anotherBackground(page, [own]);
        await systemThumb(page, characters).click();
        await expect(systemThumb(page, characters)).toHaveAttribute('aria-current', 'true');
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${characters}`);

        await newTab(page);
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${own}`);

        await chatTab.click();
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${characters}`);
        await openPage(page);
        await topHandleAt(page, 'user');
        await expect(systemThumb(page, own)).toHaveAttribute('aria-current', 'true');
        const users = await anotherBackground(page, [own, characters]);
        await systemThumb(page, users).click();
        await expect(systemThumb(page, users)).toHaveAttribute('aria-current', 'true');
        await chatTab.click();
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${characters}`);
        await tabs(page).filter({ hasText: 'New tab' }).last().click();
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${users}`);
    });

    test('keeps its own level range and refuses a pick at defaults level', async ({ page }) => {
        await openPage(page);
        const thumb = backgroundsPage(page).getByRole('slider', { name: 'Narrowest level', exact: true });
        const user = (await backgroundsPage(page).locator('[data-kit="level-range"] [data-stop]').evaluateAll(stops => stops.map(stop => stop.getAttribute('data-stop')))).indexOf('user');
        await expect(thumb).toHaveAttribute('aria-valuenow', String(user));
        await topHandleAt(page, 'default');
        await expect(page.locator('#settings_levels .settings_level_label[data-level="user"]')).toHaveClass(/settings_level_in_range/);

        const before = await currentBackground(page);
        const file = await anotherBackground(page);
        await systemThumb(page, file).click();
        await expect(backgroundsPage(page).getByText(/^Not saved: /)).toBeVisible();
        expect(await currentBackground(page)).toBe(before);
    });

    test('Auto-select picks the background the model names for the messages of the tab used last', async ({ page }) => {
        let named = '';
        const mock = await startLlamaCpp({ reply: () => named });
        try {
            await connectLlamaCpp(page, mock.url);
            await openNewChat(page, 'Scout');
            await openPage(page);
            const file = await anotherBackground(page);
            named = file.replace(/\.[^.]+$/, '');
            await backgroundsPage(page).getByRole('button', { name: 'Auto-select', exact: true }).click();
            await expect(systemThumb(page, file)).toHaveAttribute('aria-current', 'true', { timeout: 20000 });
            const prompt = mock.log.find(entry => entry.url.startsWith('/completion'))?.body.prompt;
            expect(prompt).toContain('Where are we?');
            expect(prompt).toContain(`- ${named}`);
        } finally {
            await mock.close();
        }
    });

    test('Show lists the backgrounds of a folder,added one by one or picked together', async ({ page }) => {
        await openPage(page);
        const folder = 'E2E folder';
        await backgroundsPage(page).getByRole('button', { name: 'Folders', exact: true }).click();
        await page.getByRole('menuitem', { name: 'New folder…', exact: true }).click();
        await dialog(page, 'New folder').getByRole('textbox', { name: 'Name', exact: true }).fill(folder);
        await dialog(page, 'New folder').getByRole('button', { name: 'Save', exact: true }).click();
        await expect(dialog(page, 'New folder')).toHaveCount(0);

        const file = await anotherBackground(page);
        await thumbAction(page, systemThumb(page, file), 'Folders…');
        const folders = page.getByRole('dialog', { name: /^Folders of / });
        await folders.getByRole('checkbox', { name: folder, exact: true }).click();
        await folders.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(folders).toHaveCount(0);

        await choose(page, 'Show', folder);
        await expect(library(page).locator('[data-item]')).toHaveCount(1);
        await expect(systemThumb(page, file)).toBeVisible();
        await choose(page, 'Show', 'All');
        await expect(library(page).locator('[data-item]').nth(1)).toBeVisible();

        const more = await anotherBackground(page, [file]);
        const others = await anotherBackground(page, [file, more]);
        await systemThumb(page, more).locator('[data-part="tick"]').click();
        await systemThumb(page, others).click();
        await expect(backgroundsPage(page).getByRole('status').filter({ hasText: '2 selected' })).toBeVisible();
        await backgroundsPage(page).getByRole('button', { name: 'Add to folder…', exact: true }).click();
        await dialog(page, 'Add to folders').getByRole('checkbox', { name: folder, exact: true }).click();
        await dialog(page, 'Add to folders').getByRole('button', { name: 'Save', exact: true }).click();
        await expect(backgroundsPage(page).getByRole('status').filter({ hasText: 'selected' })).toHaveCount(0);
        await choose(page, 'Show', folder);
        await expect(library(page).locator('[data-item]')).toHaveCount(3);
    });

    test('Picture size sets the columns, kept across widths', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await openPage(page);
        const columns = () => library(page).getByRole('row').first().locator('[data-item]').count();
        await expect.poll(columns).toBeGreaterThan(1);
        const size = backgroundsPage(page).getByRole('slider', { name: 'Picture size (px)', exact: true });
        await size.focus();
        await size.press('End');
        await expect.poll(columns).toBe(1);
        await page.setViewportSize({ width: 1400, height: 900 });
        await expect.poll(columns).toBeGreaterThan(1);
    });

    test('Fit persists over reload', async ({ page }) => {
        await openPage(page);
        const current = await page.locator('#bg1').getAttribute('class') ?? '';
        const [next, label] = /\bcover\b/.test(current) ? ['contain', 'Contain'] : ['cover', 'Cover'];
        await choose(page, 'Fit', label);
        await expect(page.locator('#bg1')).toHaveClass(new RegExp(`\\b${next}\\b`));
        await page.reload();
        await testSetup.awaitST({ page });
        await expect(page.locator('#bg1')).toHaveClass(new RegExp(`\\b${next}\\b`));
    });
});
