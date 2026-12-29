import { test, expect } from './fixtures.js';
import { personasPage, testSetup, useTheme } from './frontent-test-utils.js';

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

/** @param {import('@playwright/test').Locator} popup */
const surfaceOf = popup => popup.evaluate(element => {
    const { backgroundColor, borderTopColor, borderTopStyle, borderTopWidth, borderTopLeftRadius, boxShadow, backdropFilter } = getComputedStyle(element);
    return { backgroundColor, borderTopColor, borderTopStyle, borderTopWidth, borderTopLeftRadius, boxShadow, backdropFilter };
});

test.describe('Kit dialog', () => {
    test.beforeEach(testSetup.awaitST);

    test('a dialog, a list and a tooltip have the theme\'s translucent panel color, border and blur', async ({ page }) => {
        await useTheme(page, 'E2E glass', {
            'theme/blur_tint_color': 'rgba(20, 60, 100, 0.4)',
            'theme/border_color': 'rgba(200, 50, 150, 0.8)',
        });
        // No setting sets the blur: a theme does it in its CSS.
        await page.addStyleTag({ content: ':root { --st-blur: 7px; }' });
        const surface = {
            backgroundColor: 'rgba(20, 60, 100, 0.4)',
            borderTopColor: 'rgba(200, 50, 150, 0.8)',
            borderTopStyle: 'solid',
            borderTopWidth: '1px',
            borderTopLeftRadius: '10px',
            boxShadow: 'rgba(0, 0, 0, 0.7) 0px 0px 14px 0px',
            backdropFilter: 'blur(7px)',
        };
        await page.locator('#rail [data-command="page.open.personas"]').click();
        await personasPage(page).getByRole('combobox', { name: 'Sort order', exact: true }).click();
        const list = personasPage(page).getByRole('listbox', { name: 'Sort order', exact: true });
        await expect(list).toBeVisible();
        await expect.poll(() => surfaceOf(list)).toEqual(surface);
        await page.keyboard.press('Escape');
        await expect(list).toBeHidden();
        // One that shows an icon alone: a tab's mark shows its name only while that is cut short.
        await page.locator('[data-tip=""]').filter({ visible: true }).first().hover();
        await expect(page.locator('[data-kit="tooltip"]')).toBeVisible();
        expect(await surfaceOf(page.locator('[data-kit="tooltip"]'))).toEqual(surface);
        await personasPage(page).getByRole('button', { name: 'New persona', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'New persona', exact: true });
        await expect(dialog).toBeVisible();
        expect(await surfaceOf(dialog)).toEqual(surface);
        expect(await dialog.evaluate(element => getComputedStyle(element, '::backdrop').backgroundColor)).toBe('rgba(0, 0, 0, 0.3)');
    });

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
                probe.style.cssText = 'background: var(--st-raised); border: 1px solid var(--st-border); border-radius: var(--st-popup-radius); color: var(--st-text)';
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
