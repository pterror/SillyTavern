import { test, expect } from './fixtures.js';
import { newTabButton, testSetup, windowTabs } from './frontent-test-utils.js';
import { connectLlamaCpp, createCharacter, startLlamaCpp } from './llamacpp-mock.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').Locator} Locator */

const GREETING = 'You are early, says Mira.';
const LONG = 'long';

/** What there is to see and use of the chat in the tab shown. @param {Page} page */
function chatOf(page) {
    const tab = page.locator('.page-tab[data-page=chat]').filter({ visible: true });
    const messages = tab.getByRole('feed', { name: 'Messages' }).getByRole('article');
    return {
        messages,
        last: messages.last(),
        box: tab.getByRole('textbox', { name: 'Message', exact: true }),
        undo: tab.getByRole('button', { name: 'Undo' }),
        stop: tab.getByRole('button', { name: 'Stop the reply' }).last(),
    };
}

/** @param {Locator} message @param {string} name */
const use = (message, name) => message.getByRole('button', { name, exact: true }).click();

/** @param {Page} page @param {RegExp} picker @param {string} name */
async function pick(page, picker, name) {
    const field = page.getByRole('combobox', { name: picker }).filter({ visible: true });
    await field.fill(name);
    await page.getByRole('option', { name, exact: true }).filter({ visible: true }).click();
}

/** @param {Page} page @param {string} text */
async function send(page, text) {
    const { box } = chatOf(page);
    await box.click();
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
}

/** @type {Awaited<ReturnType<typeof startLlamaCpp>>} */
let mock;
let next = 'Mock reply';
/** Mira's id. */
let mira = '';

test.beforeEach(async ({ page }) => {
    next = 'Mock reply';
    mock = await startLlamaCpp({
        reply: n => (next === LONG ? Array.from({ length: 600 }, (_, i) => `word${i}`).join(' ') : `${next} ${n}.`),
        pieceDelayMs: 50,
    });
    await testSetup.awaitST({ page });
    mira = JSON.parse(await createCharacter(page, 'Mira', GREETING)).character;
    await connectLlamaCpp(page, mock.url, { streaming: true });
    await pick(page, /Start with/, 'Mira');
    await expect(chatOf(page).last).toContainText(GREETING);
});

test.afterEach(async () => {
    await mock.close();
});

test('a message is sent and answered; the reply is written again, swiped and continued', async ({ page }) => {
    const { messages, last, box } = chatOf(page);
    await send(page, 'Hello *there*.');
    await expect(messages.nth(1)).toContainText('Hello there.');
    await expect(last).toContainText('Mock reply 1.');
    await expect(messages).toHaveCount(3);
    await expect(box).toHaveText('Write a message');

    await use(last, 'Regenerate the last reply');
    await expect(last).toContainText('Mock reply 2.');
    await use(last, 'Next version');
    await expect(last).toContainText('Mock reply 3.');
    await use(last, 'Previous version');
    await expect(last).toContainText('Mock reply 2.');

    next = ' And more';
    await use(last, 'Continue the last reply');
    await expect(last).toContainText('Mock reply 2. And more 4.');
    await expect(messages).toHaveCount(3);
});

test('a reply shows as it is written and can be stopped, keeping what there is', async ({ page }) => {
    const { last, stop, messages } = chatOf(page);
    next = LONG;
    await send(page, 'Tell me.');
    await expect(last).toContainText('word3');
    await stop.click();
    await expect(stop).toBeHidden();
    await expect(messages).toHaveCount(3);
    await expect(last).toContainText('word3');
    await expect(last).not.toContainText('word599');
    await page.reload();
    await expect(last).toContainText('word3', { timeout: 30000 });
});

test('a reply that fails says so and the message stays', async ({ page }) => {
    const { last, messages } = chatOf(page);
    mock.state.failCompletion = true;
    await send(page, 'Hello.');
    await expect(last).toContainText('No reply:');
    await expect(messages.nth(1)).toContainText('Hello.');
    await use(last, 'Dismiss');
    await expect(last).toContainText('Hello.');
});

test('what is typed a key at a time stays as typed, through a reload', async ({ page }) => {
    const { box } = chatOf(page);
    await box.click();
    // Slow enough that the server answers between two keys.
    await page.keyboard.type('Half a line', { delay: 100 });
    await expect(box).toHaveText('Half a line');
    await page.reload();
    await expect(box).toHaveText('Half a line', { timeout: 30000 });
});

test('Escape closes an edit and keeps it; it can be gone on with, saved or discarded', async ({ page }) => {
    const { messages } = chatOf(page);
    await send(page, 'First.');
    const mine = messages.nth(1);
    await expect(messages.last()).toContainText('Mock reply 1.');
    const editor = mine.getByRole('textbox', { name: 'Edit message' });

    await use(mine, 'Edit');
    await expect(editor).toBeFocused();
    await page.keyboard.press('End');
    await page.keyboard.type(' Then more.');
    await page.keyboard.press('Escape');
    await expect(editor).toBeHidden();
    await expect(mine).toContainText('This message has an unfinished edit.');
    await use(mine, 'Go on editing');
    await expect(editor).toHaveText('First. Then more.');
    await use(mine, 'Save the message edit');
    await expect(mine).toContainText('First. Then more.');
    await expect(mine).not.toContainText('unfinished edit');

    await use(mine, 'Edit');
    await expect(editor).toBeFocused();
    await page.keyboard.press('End');
    await page.keyboard.type(' No.');
    await use(mine, 'Discard the edit');
    await expect(editor).toBeHidden();
    await expect(mine).not.toContainText('No.');
    await expect(mine).not.toContainText('unfinished edit');
});

test('a deleted message comes back with Undo, in its place', async ({ page }) => {
    const { messages, undo } = chatOf(page);
    await send(page, 'First.');
    await expect(messages.last()).toContainText('Mock reply 1.');
    await use(messages.nth(1), 'Delete');
    await expect(messages).toHaveCount(2);
    await undo.click();
    await expect(messages).toHaveCount(3);
    await expect(messages.nth(1)).toContainText('First.');
    await expect(undo).toBeHidden();
});

test('a long chat can be scrolled up from its end, and stays there while a reply is written', async ({ page }) => {
    const { messages, last, stop } = chatOf(page);
    await send(page, 'First.');
    await expect(last).toContainText('Mock reply 1.');
    await page.evaluate(async (character) => {
        const { act } = await import('/scripts/tab-session.js');
        const { newUi } = await import('/scripts/new-ui-page.js');
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const answer = await fetch('/api/ui/states.of', {
            method: 'POST',
            headers,
            body: JSON.stringify({ character, limit: 1 }),
        });
        const [{ history, at }] = (await answer.json()).value.states;
        const lines = Array.from({ length: 80 }, (_, i) => ({
            text: Array((i % 7) + 1)
                .fill(`Line ${i}.`)
                .join('\n\n'),
        }));
        const added = await act(newUi().tabs.chatSession(), 'messages.add', { history, after: at, messages: lines });
        if (!added.ok) throw new Error(added.error);
    }, mira);
    await expect(last).toContainText('Line 79.');
    await expect(last).toBeInViewport();

    next = Array(60).fill('More').join(' ');
    await send(page, 'Go on.');
    await expect(stop).toBeVisible();
    await last.hover();
    await page.mouse.wheel(0, -100000);
    const first = messages.filter({ hasText: GREETING });
    await expect(first).toBeInViewport();
    await expect(stop).toBeHidden({ timeout: 15000 });
    await expect(first).toBeInViewport();
});

test('each tab is in its own chat, and the last point with a character is found again', async ({ page }) => {
    const { box, messages } = chatOf(page);
    await createCharacter(page, 'Oren', 'Oren nods.');
    await send(page, 'To Mira.');
    await expect(messages.last()).toContainText('Mock reply 1.');
    await box.click();
    await page.keyboard.type('Unsent to Mira');

    await newTabButton(page).click();
    await pick(page, /Start with/, 'Oren');
    await expect(messages).toHaveCount(1);
    await expect(messages.last()).toContainText('Oren nods.');
    await expect(box).toHaveText('Write a message');

    await windowTabs(page).filter({ hasText: 'Mira' }).click();
    await expect(messages).toHaveCount(3);
    await expect(box).toHaveText('Unsent to Mira');

    await newTabButton(page).click();
    await pick(page, /Go to the last point/, 'Mira');
    await expect(messages).toHaveCount(3);
    await expect(messages.nth(1)).toContainText('To Mira.');
});
