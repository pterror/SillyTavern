import { test, expect } from './fixtures.js';
import { personaRows, testSetup } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/** @param {import('@playwright/test').Page} page */
async function loadApp(page) {
    await testSetup.awaitST({ page });
    await page.evaluate(() => {
        window['__appReady'] = false;
        const { eventSource, eventTypes } = window['stTest'].context();
        eventSource.once(eventTypes.APP_READY, () => { window['__appReady'] = true; });
    });
    await page.waitForFunction(() => window['__appReady'], null, { timeout: 60000 });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {string} description
 * @returns {Promise<string>}
 */
async function createCharacter(page, name, description) {
    return page.evaluate(async ({ name, description }) => {
        const { getRequestHeaders } = await import('./script.js');
        const form = new FormData();
        form.set('ch_name', name);
        form.set('description', description);
        const response = await fetch('/api/characters/create', { method: 'POST', headers: getRequestHeaders({ omitContentType: true }), body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return response.text();
    }, { name, description });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string|number} characterId
 * @param {string} personaKey
 * @returns {Promise<{ converted: boolean, persona: { name: string, description: string } | null }>}
 */
async function convert(page, characterId, personaKey) {
    const converted = await page.evaluate(async (characterId) => {
        const { convertCharacterToPersona } = await import('./scripts/personas.js');
        return convertCharacterToPersona(characterId);
    }, characterId);
    const [persona] = await personaRows(page, [personaKey]);
    return { converted, persona };
}

test.describe('convertCharacterToPersona', () => {
    test.beforeEach(async ({ page }) => {
        await loadApp(page);
    });

    test('converts a character missing from charactersStore, keeping its description', async ({ page }) => {
        await page.route('**/api/characters/changes', route => route.fulfill({ status: 500 }));
        const name = 'PersonaUncached';
        const avatar = await createCharacter(page, name, 'A quiet librarian.');
        const isCached = await page.evaluate(async (avatar) => {
            const { charactersStore } = await import('./scripts/character-store.js');
            return charactersStore.has(avatar);
        }, avatar);
        expect(isCached).toBe(false);

        const result = await convert(page, avatar, `${name} (Persona).png`);

        expect(result.converted).toBe(true);
        expect(result.persona?.name).toBe(name);
        expect(result.persona?.description).toBe('A quiet librarian.');
    });

});
