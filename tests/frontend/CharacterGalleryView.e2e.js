import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage } from './frontent-test-utils.js';

test.describe('Character Gallery View', () => {
    test.beforeEach(testSetup.awaitST);

    test('places the favorite star inside the card', async ({ page }) => {
        await openCharactersPage(page);
        const card = page.locator('.characters-page-rows .character_select').first();
        await expect(card).toBeVisible();
        await card.evaluate(el => el.classList.add('is_fav'));
        const [cardBox, starBox, avatarBox] = await Promise.all([
            card.boundingBox(),
            card.locator('.ch_fav_icon').boundingBox(),
            card.locator('.avatar').boundingBox(),
        ]);
        expect(starBox.x + starBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width - 9);
        expect(starBox.y).toBeGreaterThanOrEqual(cardBox.y + 9);
        expect(starBox.x).toBeGreaterThan(avatarBox.x + avatarBox.width);
    });

    test('keeps card height with few search results', async ({ page }) => {
        await openCharactersPage(page);
        const cards = page.locator('.characters-page-rows .character_select');
        await expect(cards.first()).toBeVisible();
        const search = page.locator('.characters-page [id$="-character_search_bar"]');
        if (!await search.isVisible()) await page.locator('.characters-page [data-action="search"]').click();
        await search.fill('Seraphina');
        await expect(cards).toHaveCount(1);
        const listHeight = (await page.locator('.characters-page-rows').boundingBox()).height;
        const cardHeight = (await cards.first().boundingBox()).height;
        expect(cardHeight).toBeLessThan(listHeight / 2);
    });
});
