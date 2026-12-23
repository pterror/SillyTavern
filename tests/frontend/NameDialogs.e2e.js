import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';
import { createCharacter, openCharacter } from './llamacpp-mock.js';

const TAKEN = 'This chat already has a bookmark with that name.';

/** @param {import('@playwright/test').Page} page */
async function openChat(page) {
    await testSetup.awaitST({ page });
    const avatar = await createCharacter(page, 'Alice', 'Hello.');
    await openCharacter(page, avatar);
    await page.evaluate(async (avatar) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const { ensureFirstMessageRow } = await import('/scripts/chat-store.js');
        const after = await ensureFirstMessageRow(0);
        const response = await fetch('/api/chats/message/append', {
            method: 'POST',
            headers,
            body: JSON.stringify({ avatar_url: avatar, after_node_id: after, messages: [
                { name: 'User', is_user: true, mes: 'Where to?', send_date: new Date().toISOString(), extra: {} },
            ] }),
        });
        if (!response.ok) throw new Error(`append failed: ${response.status}`);
        const { reloadCurrentChat } = await import('/script.js');
        await reloadCurrentChat();
    }, avatar);
    await expect(page.locator('#chat .mes')).toHaveCount(2);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} mesId
 */
const star = (page, mesId) => page.locator(`#chat .mes[mesid="${mesId}"] .mes_bookmark_add`);

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} mesId
 */
async function clickStar(page, mesId) {
    const message = page.locator(`#chat .mes[mesid="${mesId}"]`);
    await message.hover();
    if (!await star(page, mesId).isVisible()) await message.locator('.extraMesButtonsHint').click();
    await star(page, mesId).click();
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} title
 */
function dialogParts(page, title) {
    const dialog = page.getByRole('dialog', { name: title, exact: true });
    return {
        dialog,
        field: dialog.getByLabel('Name', { exact: true }),
        problem: dialog.getByRole('alert'),
        button: (/** @type {string} */ name) => dialog.getByRole('button', { name, exact: true }),
    };
}

/** @param {import('@playwright/test').Page} page */
async function openChatList(page) {
    await page.locator('#options_button').click();
    await page.locator('.commandMenu [role=menuitem]', { hasText: 'Bookmarks' }).click();
    await expect(page.locator('#select_chat_popup')).toBeVisible();
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} text
 */
const chatRow = (page, text) => page.locator('#select_chat_div .select_chat_block_wrapper', { hasText: text });

test.describe('bookmark dialog', () => {
    test('Enter on the empty field saves under the placeholder name', async ({ page }) => {
        await openChat(page);
        await clickStar(page, 0);
        const { dialog, field } = dialogParts(page, 'Bookmark');
        await expect(field).toBeFocused();
        await expect(field).toHaveValue('');
        await expect(field).toHaveAttribute('placeholder', 'Bookmark 1');
        await field.press('Enter');
        await expect(dialog).toHaveCount(0);
        await expect(star(page, 0)).toHaveAttribute('title', 'Bookmarked: Bookmark 1');
        await expect(page.locator('.toast-success .toast-message')).toHaveText('Bookmarked "Bookmark 1"');

        await clickStar(page, 1);
        await expect(field).toHaveAttribute('placeholder', 'Bookmark 2');
    });

    test('Cancel and Escape save nothing', async ({ page }) => {
        await openChat(page);
        const { dialog, field, button } = dialogParts(page, 'Bookmark');
        for (const cancel of [() => button('Cancel').click(), () => field.press('Escape')]) {
            await clickStar(page, 0);
            await expect(field).toBeFocused();
            await cancel();
            await expect(dialog).toHaveCount(0);
        }
        await expect(star(page, 0)).toHaveAttribute('title', 'Bookmark this message');
        await openChatList(page);
        await expect(page.locator('#select_chat_div')).toHaveText('No bookmarks yet.');
    });

    test('renames the bookmark of a bookmarked message', async ({ page }) => {
        await openChat(page);
        await clickStar(page, 0);
        const make = dialogParts(page, 'Bookmark');
        await make.field.fill('Harbor');
        await make.button('Save').click();
        await expect(star(page, 0)).toHaveAttribute('title', 'Bookmarked: Harbor');

        await clickStar(page, 0);
        const rename = dialogParts(page, 'Rename bookmark');
        await expect(rename.field).toHaveValue('Harbor');
        await rename.field.fill('Lighthouse');
        await rename.field.press('Enter');
        await expect(rename.dialog).toHaveCount(0);
        await expect(star(page, 0)).toHaveAttribute('title', 'Bookmarked: Lighthouse');

        await openChatList(page);
        await expect(chatRow(page, 'Lighthouse')).toHaveCount(1);
        await expect(chatRow(page, 'Harbor')).toHaveCount(0);
    });

    test('a taken name keeps the dialog open with what was typed', async ({ page }) => {
        await openChat(page);
        const { dialog, field, problem, button } = dialogParts(page, 'Bookmark');
        await clickStar(page, 0);
        await field.fill('Harbor');
        await button('Save').click();
        await expect(dialog).toHaveCount(0);

        await clickStar(page, 1);
        await field.fill('Harbor');
        await button('Save').click();
        await expect(problem).toHaveText(TAKEN);
        await expect(field).toHaveValue('Harbor');
        await expect(field).toBeFocused();
        await expect(field).toHaveAttribute('aria-invalid', 'true');

        await field.fill('Pier');
        await expect(problem).toBeEmpty();
        await field.press('Enter');
        await expect(dialog).toHaveCount(0);
        await expect(star(page, 1)).toHaveAttribute('title', 'Bookmarked: Pier');
    });

    test('a failed save says so and can be retried', async ({ page }) => {
        await openChat(page);
        const { dialog, field, problem } = dialogParts(page, 'Bookmark');
        await clickStar(page, 0);
        await page.route('**/api/chats/bookmark', route => route.fulfill({ status: 500, json: { error: true } }), { times: 1 });
        await field.fill('Harbor');
        await field.press('Enter');
        await expect(problem).toHaveText('The bookmark could not be saved.');
        await field.press('Enter');
        await expect(dialog).toHaveCount(0);
        await expect(star(page, 0)).toHaveAttribute('title', 'Bookmarked: Harbor');
    });
});

test.describe('chat rename dialog', () => {
    /**
     * @param {import('@playwright/test').Page} page
     * @param {string[]} names one for each message, in order
     */
    async function openListWith(page, names) {
        await openChat(page);
        for (const [i, name] of names.entries()) {
            await clickStar(page, i);
            const { dialog, field } = dialogParts(page, 'Bookmark');
            await field.fill(name);
            await field.press('Enter');
            await expect(dialog).toHaveCount(0);
        }
        await openChatList(page);
    }

    test('renames a chat; an empty field or Cancel changes nothing', async ({ page }) => {
        await openListWith(page, ['Harbor']);
        const { dialog, field, button } = dialogParts(page, 'Rename chat');
        const open = () => chatRow(page, 'Harbor').locator('.renameChatButton').click();

        await open();
        await expect(field).toHaveValue('Harbor');
        await field.fill('Pier');
        await button('Cancel').click();
        await expect(dialog).toHaveCount(0);

        await open();
        await expect(field).toHaveValue('Harbor');
        await field.fill('');
        await field.press('Enter');
        await expect(dialog).toHaveCount(0);

        await open();
        await field.fill('Lighthouse');
        await field.press('Enter');
        await expect(dialog).toHaveCount(0);
        await expect(chatRow(page, 'Lighthouse')).toHaveCount(1);
        await expect(chatRow(page, 'Harbor')).toHaveCount(0);
    });

    test('a chat without a name starts with an empty field', async ({ page }) => {
        // The server lists only named rows here
        await page.route('**/api/chats/search', async route => {
            const response = await route.fetch();
            const listed = await response.json();
            await route.fulfill({ response, json: { ...listed, results: listed.results.map((/** @type {any} */ row) => ({ ...row, label: null, bookmark: null })) } });
        }, { times: 1 });
        await openListWith(page, ['Harbor']);
        await chatRow(page, 'Hello.').locator('.renameChatButton').click();
        const { dialog, field } = dialogParts(page, 'Rename chat');
        await expect(field).toHaveValue('');
        await field.fill('Travels');
        await field.press('Enter');
        await expect(dialog).toHaveCount(0);
        await expect(chatRow(page, 'Travels')).toHaveCount(1);
    });

    test('a taken name keeps the dialog open with what was typed', async ({ page }) => {
        await openListWith(page, ['Harbor', 'Pier']);
        await chatRow(page, 'Pier').locator('.renameChatButton').click();
        const { field, problem } = dialogParts(page, 'Rename chat');
        await field.fill('Harbor');
        await field.press('Enter');
        await expect(problem).toHaveText(TAKEN);
        await expect(field).toHaveValue('Harbor');
    });
});
