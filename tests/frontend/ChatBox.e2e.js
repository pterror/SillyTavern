import { test, expect } from './fixtures.js';
import { chatBox, pasteInto, testSetup } from './frontent-test-utils.js';
import { connectLlamaCpp, startLlamaCpp } from './llamacpp-mock.js';

/** @type {ReturnType<typeof startLlamaCpp> | null} llama.cpp mock shared by these tests, so none reaches an online model */
let model = null;
test.afterAll(async () => {
    await (await model)?.close();
    model = null;
});

/** @param {import('@playwright/test').Page} page */
async function openSeraphina(page) {
    await page.evaluate(async () => {
        // @ts-ignore
        await stTest.context().openCharacterChat('default_Seraphina.png');
    });
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
    model ??= startLlamaCpp();
    await connectLlamaCpp(page, (await model).url);
    await expect(chatBox(page)).toHaveCount(1, { timeout: 10000 });
}

/** @param {import('@playwright/test').Page} page */
function boxText(page) {
    return page.evaluate(async () => (await import('/scripts/chat-box.js')).chatBoxText());
}

test.describe('chat box', () => {
    test('shows .format-bar above a selection and applies its bold tool', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openSeraphina(page);
        const bar = page.locator('.format-bar');
        await chatBox(page).click();
        await page.keyboard.type('loud');
        await expect(bar).toBeHidden();
        await page.keyboard.press('ControlOrMeta+a');
        await expect(bar).toBeVisible();
        await expect(bar.locator('button')).toHaveCount(12);
        const line = await page.locator('#chat_box .cm-line').first().boundingBox();
        const shown = await bar.boundingBox();
        if (!line || !shown) throw new Error('The line or the bar has no box');
        expect(shown.y + shown.height).toBeLessThanOrEqual(line.y + 2);
        expect(line.y - (shown.y + shown.height)).toBeLessThan(24);
        expect(shown.x).toBeLessThan(line.x + line.width);
        await bar.locator('button[data-tool="bold"]').click();
        expect(await boxText(page)).toBe('**loud**');
        await expect(chatBox(page)).toBeFocused();
        await page.keyboard.press('End');
        await expect(bar).toBeHidden();
    });

    test.describe('hasTouch', () => {
        test.use({ hasTouch: true });

        test('pins .format-bar to the viewport bottom while focused', async ({ page }) => {
            await testSetup.awaitST({ page });
            await openSeraphina(page);
            const bar = page.locator('.format-bar');
            await chatBox(page).tap();
            await expect(bar).toBeVisible();
            const size = page.viewportSize();
            const shown = await bar.boundingBox();
            if (!size || !shown) throw new Error('The page or the bar has no box');
            expect(shown.x).toBe(0);
            expect(shown.width).toBe(size.width);
            expect(Math.abs(shown.y + shown.height - size.height)).toBeLessThan(1);
            const input = await page.locator('#chat_box .cm-editor').boundingBox();
            expect(input && input.y + input.height).toBeLessThanOrEqual(shown.y + 1);
            await bar.locator('button[data-tool="bold"]').tap();
            await page.keyboard.type('loud');
            expect(await boxText(page)).toBe('**loud**');
            await expect(bar).toBeVisible();
            await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).blur());
            await expect(bar).toBeHidden();
            await expect(page.locator('#chat_box .cm-editor')).toBeVisible();
            const unpinned = await page.locator('#chat_box .cm-editor').boundingBox();
            expect(unpinned && unpinned.y + unpinned.height).toBeGreaterThan(shown.y);
        });
    });

    test('makes the selection inline code on Ctrl+E', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openSeraphina(page);
        await page.evaluate(async () => {
            (await import('/scripts/view-state.js')).setViewState('enable_md_hotkeys', true);
        });
        await chatBox(page).click();
        await page.keyboard.type('loud');
        await page.keyboard.press('Control+a');
        await page.keyboard.press('Control+e');
        expect(await boxText(page)).toBe('`loud`');
    });

    test('pastes as plain text; Ctrl+Alt+V switches to markdown, then HTML', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openSeraphina(page);
        await chatBox(page).click();
        await pasteInto(chatBox(page), { 'text/html': '<p>Hello <b>bold</b>.</p>', 'text/plain': 'Hello bold.' });
        expect(await boxText(page)).toBe('Hello bold.');
        const picker = page.locator('#chat_box .paste-picker');
        await expect(picker.locator('.paste-picker-toggle')).toContainText('Text only');
        await page.keyboard.press('Control+Alt+v');
        expect(await boxText(page)).toBe('Hello **bold**.');
        await page.keyboard.press('Control+Alt+v');
        expect(await boxText(page)).toContain('<b>bold</b>');
    });

    test('shows .macro-cursor-tooltip for the macro at the cursor', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openSeraphina(page);
        await chatBox(page).click();
        await page.keyboard.type('Hi {{user}}');
        const tooltip = page.locator('#chat_box .macro-cursor-tooltip');
        await expect(tooltip).toBeVisible();
        await expect(tooltip).toContainText('{{user}}');
        const area = await page.locator('#chat_box').boundingBox();
        await page.keyboard.press('Home');
        await expect(tooltip).toHaveCount(0);
        expect(await page.locator('#chat_box').boundingBox()).toEqual(area);
    });

    test('shows .macro-pill for macros and toggles them with Ctrl+Shift+M', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openSeraphina(page);
        await chatBox(page).click();
        await page.keyboard.type('Hi {{char}} and');
        const pill = page.locator('#chat_box .macro-pill-mention');
        await expect(pill).toHaveCount(1);
        await page.keyboard.press('Control+Shift+m');
        await expect(page.locator('#chat_box .macro-pill')).toHaveCount(0);
        await page.keyboard.press('Control+Shift+m');
        await expect(pill).toHaveCount(1);
        await pill.dblclick();
        await expect(page.locator('#chat_box .macro-pill')).toHaveCount(0);
        await page.keyboard.press('End');
        await expect(pill).toHaveCount(1);
        expect(await boxText(page)).toBe('Hi {{char}} and');
    });

    test('rerenders at once when encode_tags changes', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openSeraphina(page);
        await chatBox(page).click();
        await page.keyboard.type('a <b>loud</b> word');
        const bold = page.locator('#chat_box .cm-content b');
        await expect(bold).toHaveCount(1);
        const showTags = (/** @type {boolean} */ on) => page.evaluate((on) => {
            const box = /** @type {HTMLInputElement} */ (document.getElementById('encode_tags'));
            box.checked = on;
            box.dispatchEvent(new Event('input', { bubbles: true }));
        }, on);
        await showTags(true);
        await expect(bold).toHaveCount(0);
        await expect(page.locator('#chat_box .cm-content')).toContainText('<b>loud</b>');
        await showTags(false);
        await expect(bold).toHaveCount(1);
    });

    test('suggests mentions after @', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openSeraphina(page);
        await chatBox(page).click();
        await page.keyboard.type('hi @');
        await expect(page.locator('.cm-tooltip-autocomplete')).toBeVisible();
        await page.keyboard.press('Escape');
    });
});

