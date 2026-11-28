import { test, expect } from './fixtures.js';
import { testSetup, openInfoTab, chatBox } from './frontent-test-utils.js';
import { openCharacter, startLlamaCpp, connectLlamaCpp } from './llamacpp-mock.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

test.beforeEach(testSetup.awaitST);

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {string[]} greetings
 * @returns {Promise<string>}
 */
function createCharacter(page, name, greetings) {
    return page.evaluate(async ({ name, greetings }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders({ omitContentType: true });
        const form = new FormData();
        form.set('ch_name', name);
        form.set('first_mes', greetings[0]);
        for (const text of greetings.slice(1)) form.append('alternate_greetings', text);
        const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return (await response.text()).trim();
    }, { name, greetings });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
async function usePersona(page, name) {
    await page.evaluate(async (name) => {
        // @ts-ignore
        const commands = stTest.context().SlashCommandParser.commands;
        const id = String(await commands['persona-create'].callback({ name, select: 'false' }));
        const { setUserAvatar } = await import('/scripts/personas.js');
        await setUserAvatar(id);
    }, name);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} swipeId
 */
async function showGreeting(page, swipeId) {
    await page.evaluate(async (swipeId) => {
        const { swipe } = await import('/script.js');
        const { SWIPE_DIRECTION, SWIPE_SOURCE } = await import('/scripts/constants.js');
        // @ts-ignore
        const current = stTest.context().siblingsOf(stTest.context().chat[0]).index;
        await swipe(null, swipeId > current ? SWIPE_DIRECTION.RIGHT : SWIPE_DIRECTION.LEFT, { source: SWIPE_SOURCE.SWIPE_PICKER, forceMesId: 0, forceSibling: await (await import('/scripts/node-navigation.js')).siblingNameAt(0, swipeId) });
    }, swipeId);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string[]} avatars
 */
async function openGroup(page, avatars) {
    await page.evaluate(async (members) => {
        // @ts-ignore
        const context = stTest.context();
        await context.getCharacters();
        const response = await fetch('/api/groups/create', { method: 'POST', headers: context.getRequestHeaders(), body: JSON.stringify({ name: 'Greeters', members }) });
        if (!response.ok) throw new Error(`group create failed: ${response.status}`);
        const { openGroupById } = await import('/scripts/group-chats.js');
        await openGroupById(String((await response.json()).id));
    }, avatars);
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} mesId
 */
const messageText = (page, mesId) => page.locator(`#chat .mes[mesid="${mesId}"] .mes_text`);

test('renders the current persona in a greeting swiped to after a persona switch', async ({ page }) => {
    const avatar = await createCharacter(page, 'Greeter', ['Hi {{user}}.', 'Bye {{user}}.']);
    await openCharacter(page, avatar);
    await usePersona(page, 'Ann');
    await expect(messageText(page, 0)).toHaveText('Hi Ann.');
    await showGreeting(page, 1);
    await expect(messageText(page, 0)).toHaveText('Bye Ann.');
});

test('keeps rendering the persona in a greeting stored by a send', async ({ page }) => {
    const mock = await startLlamaCpp({ reply: () => 'Hello {{user}}.' });
    try {
        await connectLlamaCpp(page, mock.url);
        const avatar = await createCharacter(page, 'Stored', ['Hi {{user}}.', 'Bye {{user}}, from {{char}}.']);
        await openCharacter(page, avatar);
        await usePersona(page, 'Bo');
        await expect(messageText(page, 0)).toHaveText('Hi Bo.');
        await showGreeting(page, 1);
        await chatBox(page).fill('Me, {{user}}.');
        await page.keyboard.press('Escape');
        await page.locator('#send_but').click();
        await expect(page.locator('#chat .mes')).toHaveCount(3, { timeout: 15000 });
        await expect(messageText(page, 0)).toHaveText('Bye Bo, from Stored.');
        await expect(messageText(page, 1)).toHaveText('Me, Bo.');
        await expect(messageText(page, 2)).toHaveText('Hello {{user}}.');
    } finally {
        await mock.close();
    }
});

test('renders the current persona in the character info greeting preview', async ({ page }) => {
    const avatar = await createCharacter(page, 'Previewed', ['Hi {{user}}, I am {{char}}.']);
    await openCharacter(page, avatar);
    await usePersona(page, 'Cy');
    await expect(messageText(page, 0)).toHaveText('Hi Cy, I am Previewed.');
    await openInfoTab(page, 'greeting');
    await expect(page.locator('.field_preview[data-for="greeting_field"]')).toHaveText('Hi Cy, I am Previewed.');
});

test('renders each group member greeting with its own {{char}}', async ({ page }) => {
    const ama = await createCharacter(page, 'Ama', ['I am {{char}}, hi {{user}}.']);
    const bea = await createCharacter(page, 'Bea', ['Me, {{char}}, greeting {{user}}.']);
    await openGroup(page, [ama, bea]);
    await usePersona(page, 'Di');
    await expect(messageText(page, 0)).toHaveText('I am Ama, hi Di.');
    await showGreeting(page, 1);
    await expect(messageText(page, 0)).toHaveText('Me, Bea, greeting Di.');
});

test('keeps a typed macro in place in a message with \\r\\n line breaks', async ({ page }) => {
    const avatar = await createCharacter(page, 'Lines', ['Hello.']);
    await openCharacter(page, avatar);
    const written = 'One {{user}}.\r\nTwo {{char}}.\r\nThree.';
    await page.evaluate(async (written) => {
        // @ts-ignore
        await stTest.context().SlashCommandParser.commands['send'].callback({}, written);
    }, written);
    const mes = page.locator('#chat .mes[mesid="1"]');
    const stored = () => page.evaluate(() => {
        // @ts-ignore
        return stTest.context().chat[1].mes;
    });
    await expect(mes.locator('.mes_text')).toContainText('Three.');
    await mes.locator('.mes_edit').click();
    await expect(mes.locator('.cm-content')).toBeVisible();
    await mes.locator('.mes_edit_done').click();
    await expect(mes.locator('.cm-content')).toHaveCount(0);
    expect(await stored()).toBe(written);

    await mes.locator('.mes_edit').click();
    await mes.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' Four {{char}}');
    await mes.locator('.mes_edit_done').click();
    await expect.poll(stored).toBe('One {{user}}.\nTwo {{char}}.\nThree. Four {{char}}');
    await expect(mes.locator('.mes_text')).toContainText('Three. Four Lines');
});
