import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test, expect } from './fixtures.js';
import { createCharacters, storedCharacter, testSetup } from './frontent-test-utils.js';
import { write as writeCardPng } from '../../src/character-card-parser.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/** @param {string[]} greetings the first is the default */
function pngCard(greetings) {
    const image = fs.readFileSync(path.join(import.meta.dirname, '../../public/img/ai4.png'));
    const card = {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: { name: 'Replacement', description: 'Replaced.', first_mes: greetings[0], personality: '', scenario: '', mes_example: '', creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: greetings.slice(1), tags: [], creator: '', character_version: '', extensions: {} },
    };
    return { name: 'replacement.png', mimeType: 'image/png', buffer: writeCardPng(image, JSON.stringify(card)) };
}

/**
 * @param {ReturnType<typeof pngCard>} card
 * @returns {Promise<{ url: string, close: () => Promise<void> }>}
 */
async function serveCard(card) {
    const server = http.createServer((request, response) => {
        response.writeHead(200, { 'Content-Type': card.mimeType });
        response.end(card.buffer);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    return {
        url: `http://localhost:${port}/${card.name}`,
        close: () => new Promise(resolve => { server.close(() => resolve(undefined)); server.closeAllConnections(); }),
    };
}

/**
 * Opens the editor of a new character and presses `button` in the dialog of Replace / Update.
 * @param {import('@playwright/test').Page} page
 * @param {'Replace with File' | 'Replace with URL'} button
 * @param {string} [url]
 * @returns {Promise<string>} the character's id
 */
async function replaceNew(page, button, url) {
    await testSetup.awaitST({ page });
    const [character] = await createCharacters(page, ['Replaceable'], { greetings: ['Start A', 'Start B'] });
    await page.evaluate(async id => (await import('/scripts/new-ui-page.js')).newUi().characterEditor.open(id), character);
    await page.locator('.page-tab[data-page="character"]:not([hidden])').getByRole('button', { name: 'More…', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Replace / Update', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Replace Character', exact: true });
    if (url !== undefined) await dialog.getByRole('textbox', { name: 'URL of the character card', exact: true }).fill(url);
    await dialog.getByRole('button', { name: button, exact: true }).click();
    return character;
}

/** @param {import('@playwright/test').Page} page @param {string} character */
async function nowHolds(page, character) {
    const { data } = await storedCharacter(page, character);
    return [data.name, data.description, data.first_mes, ...data.alternate_greetings];
}

test('replaces a character with a file, keeping one of each greeting', async ({ page }) => {
    const chooser = page.waitForEvent('filechooser');
    const character = await replaceNew(page, 'Replace with File');
    await (await chooser).setFiles(pngCard(['Hello', 'Again', 'Again', 'Other']));
    await expect.poll(() => nowHolds(page, character)).toEqual(['Replacement', 'Replaced.', 'Hello', 'Again', 'Other']);
    await expect(page.locator('[data-kit="notices"]')).toContainText('A greeting was in the card twice');
});

test('replaces a character with what a URL leads to', async ({ page }) => {
    const served = await serveCard(pngCard(['Hello']));
    try {
        const character = await replaceNew(page, 'Replace with URL', served.url);
        await expect.poll(() => nowHolds(page, character)).toEqual(['Replacement', 'Replaced.', 'Hello']);
    } finally {
        await served.close();
    }
});
