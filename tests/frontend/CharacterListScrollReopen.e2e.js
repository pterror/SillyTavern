import { test, expect } from './fixtures.js';
import { characterRows, createCharacters, openCharactersPage, testSetup } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

const CHARACTER_COUNT = 24;
const SCROLLED_TO = 300;

for (const { layout, width, height } of [
    { layout: 'desktop', width: 1400, height: 500 },
    { layout: 'mobile', width: 450, height: 600 },
]) {
    test(`${layout}: the characters list keeps its place while another page is shown`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        await testSetup.awaitST({ page });
        await createCharacters(page, Array.from({ length: CHARACTER_COUNT }, (_, i) => `Scroll ${String(i).padStart(2, '0')}`));
        await openCharactersPage(page);
        const list = characterRows(page);
        const scrollTop = () => list.evaluate(el => el.scrollTop);
        await expect.poll(() => list.locator('.character_select').count()).toBeGreaterThanOrEqual(CHARACTER_COUNT);
        // While the page is still being laid out, the list undoes scrolls.
        await expect.poll(async () => {
            const before = await scrollTop();
            await list.evaluate((el, top) => { el.scrollTop = top; }, SCROLLED_TO);
            return before;
        }).toBe(SCROLLED_TO);

        await page.locator('#rail [data-command="page.open.personas"]').click();
        await expect(list).toBeHidden();
        await page.locator('#rail [data-command="page.open.characters"]').click();
        await expect(list).toBeVisible();
        await expect.poll(async () => Math.abs(await scrollTop() - SCROLLED_TO)).toBeLessThanOrEqual(8);
    });
}
