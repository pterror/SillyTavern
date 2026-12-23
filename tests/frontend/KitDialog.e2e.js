import { test, expect } from './fixtures.js';
import { personasPage, testSetup } from './frontent-test-utils.js';

/**
 * Opens the Personas page's New persona dialog.
 * @param {import('@playwright/test').Page} page
 */
async function openDialog(page) {
    await page.locator('#rail [data-command="page.open.personas"]').click();
    await personasPage(page).getByRole('button', { name: 'New persona', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New persona', exact: true });
    await expect(dialog).toBeVisible();
    return dialog;
}

test.describe('Kit dialog', () => {
    test.beforeEach(testSetup.awaitST);

    test('its box is drawn from the theme tokens, whatever the color scheme', async ({ page }) => {
        const dialog = await openDialog(page);
        for (const scheme of ['only dark', 'only light']) {
            const { box, tokens } = await dialog.evaluate((element, scheme) => {
                document.documentElement.style.setProperty('color-scheme', scheme);
                document.body.style.setProperty('color-scheme', scheme);
                const look = (/** @type {Element} */ of) => {
                    const { backgroundColor, borderTopColor, borderTopStyle, borderTopLeftRadius, color } = getComputedStyle(of);
                    return { backgroundColor, borderTopColor, borderTopStyle, borderTopLeftRadius, color };
                };
                const probe = document.createElement('div');
                probe.style.cssText = 'background: var(--st-raised); border: 1px solid var(--st-border); border-radius: var(--st-radius); color: var(--st-text)';
                document.body.append(probe);
                const looks = { box: look(element), tokens: look(probe) };
                probe.remove();
                return looks;
            }, scheme);
            expect(box).toEqual(tokens);
        }
    });

    test('in a short window its body scrolls and its actions stay in view', async ({ page }) => {
        const dialog = await openDialog(page);
        await page.setViewportSize({ width: 1000, height: 180 });
        const body = dialog.locator('> [data-part=body]');
        await expect.poll(() => body.evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThan(0);
        const box = await dialog.boundingBox();
        const actions = await dialog.locator('> [data-part=actions]').boundingBox();
        if (!box || !actions) throw new Error('no boxes');
        expect(box.height).toBeLessThanOrEqual(0.8 * 180 + 0.5);
        expect(actions.y).toBeGreaterThanOrEqual(box.y);
        expect(actions.y + actions.height).toBeLessThanOrEqual(box.y + box.height);
    });
});
