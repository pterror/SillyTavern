import { test, expect } from './fixtures.js';
import { openInfoTab, testSetup, fillCardField, createCharacterWithInfoOpen } from './frontent-test-utils.js';

/**
 * @param {import('@playwright/test').Page} page
 * @returns {string[]}
 */
function recordCountRequests(page) {
    /** @type {string[]} */
    const counted = [];
    page.on('request', (request) => {
        const path = new URL(request.url()).pathname;
        if (path.startsWith('/api/tokenizers/current/')) counted.push(`${path} ${request.postData() ?? ''}`);
    });
    return counted;
}

test.describe('character editor counts', () => {
    test.beforeEach(async ({ page }) => {
        await testSetup.awaitST({ page });
        await page.setViewportSize({ width: 1400, height: 900 });
    });

    test('shows the card counts returned by a field save', async ({ page }) => {
        const marker = 'editor-count-marker';
        const name = 'EditorCounts';
        await createCharacterWithInfoOpen(page, name);
        const counted = recordCountRequests(page);

        await openInfoTab(page, 'description');
        await page.locator('.field_edit_toggle[data-for="description_textarea"]').click();
        await fillCardField(page, 'description_textarea', `A test character who keeps a lantern lit. ${marker}`);
        const saved = page.waitForResponse(response => response.url().endsWith('/api/characters/merge-attributes') && response.ok());
        await page.locator('.field_edit_done[data-for="description_textarea"]').click();
        const cardSave = await (await saved).json();
        expect(Array.isArray(cardSave.card_token_counts?.counts)).toBe(true);
        await expect(page.locator('#result_info_total_tokens')).toHaveText(/^[1-9]\d*$/);
        expect(counted.filter(line => line.includes(marker))).toEqual([]);
    });

    test('recounts the open card on a tokenizer change', async ({ page }) => {
        const name = 'EditorRecount';
        await createCharacterWithInfoOpen(page, name);
        const counted = recordCountRequests(page);

        const saved = page.waitForResponse(response => response.url().endsWith('/api/settings/save-partial') && response.ok()
            && (response.request().postData() ?? '').includes('tokenizer'));
        await page.evaluate(() => $('#tokenizer').val('1').trigger('change'));
        const cardSave = await (await saved).json();
        expect(Array.isArray(cardSave.card_token_counts?.counts)).toBe(true);
        expect(cardSave.card_token_counts.tokenizer?.id).toBe(1);
        expect(counted.filter(line => line.includes('/count'))).toEqual([]);
    });
});
