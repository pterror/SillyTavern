import path from 'node:path';
import { test, expect } from './fixtures.js';
import { beginWith, characterRows, messagesIn, openCharactersPage, seraphina, testSetup } from './frontent-test-utils.js';

const IMAGE = path.join(import.meta.dirname, '..', '..', 'default', 'content', 'user-default.png');
const STILL = /^\/thumbnail\/s[0-9a-f]{64}\.c120x180\.(?:full|\d+-\d+-\d+-\d+)\.webp$/;

test.describe('thumbnails', () => {
    test.beforeEach(testSetup.awaitST);

    test('a character\'s picture is changed and removed everywhere, in other windows too', async ({ page }) => {
        const character = await seraphina(page);
        await openCharactersPage(page);
        const row = characterRows(page).locator(`.character_select[data-avatar="${character}"] img`).first();
        await expect(row).toHaveAttribute('src', STILL);
        const first = String(await row.getAttribute('src'));
        await expect.poll(() => row.evaluate(img => /** @type {HTMLImageElement} */ (img).naturalWidth)).toBe(120);

        const other = await page.context().newPage();
        await testSetup.awaitST({ page: other });
        await beginWith(other, [character]);
        const atMessage = messagesIn(other).first().locator('.mesAvatarWrapper img').first();
        await expect(atMessage).toHaveAttribute('src', first);

        expect(await page.evaluate(async character => (await import('/scripts/new-ui-page.js')).newUi().characterEditor.open(character), character)).toBeNull();
        const editor = page.locator('.page-tab[data-page="character"]:not([hidden])');
        const chooser = page.waitForEvent('filechooser');
        await editor.getByRole('button', { name: 'Change the image', exact: true }).click();
        await (await chooser).setFiles(IMAGE);
        const crop = page.getByRole('dialog', { name: 'Adjust the crop of the avatar image', exact: true });
        await crop.getByRole('group', { name: 'Shown part', exact: true }).press('-');
        await crop.getByRole('button', { name: 'OK', exact: true }).click();
        await expect(atMessage).toHaveAttribute('src', /\.\d+-\d+-\d+-\d+\.webp$/, { timeout: 10000 });
        const second = String(await atMessage.getAttribute('src'));
        expect(second).not.toBe(first);
        await expect(atMessage).toHaveAttribute('src', second);
        await expect(editor.locator('[data-kit=avatar] img').first()).toHaveAttribute('src', second);

        await editor.getByRole('button', { name: 'More…', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Remove the image', exact: true }).click();
        await page.getByRole('dialog', { name: 'Remove the character\'s avatar?', exact: true }).getByRole('button', { name: 'Remove', exact: true }).click();
        await expect(atMessage).toHaveAttribute('src', /img\/ai4\.png$/, { timeout: 10000 });
        await openCharactersPage(page);
        await expect(row).toHaveAttribute('src', /img\/ai4\.png$/);
    });
});
