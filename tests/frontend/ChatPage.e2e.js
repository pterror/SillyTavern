import { test, expect } from './fixtures.js';
import { beginWith, characterRows, newTabButton, openCharactersPage, testSetup, windowTabs } from './frontent-test-utils.js';
import { connectLlamaCpp, createCharacter, startLlamaCpp } from './llamacpp-mock.js';
import { connectOpenAICompat, startOpenAICompat } from './openai-mock.js';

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
        stop: tab.getByRole('button', { name: 'Stop', exact: true }).last(),
    };
}

/** @param {Locator} message @param {string} name */
async function use(message, name) {
    // A message shows its buttons once pointed at.
    await message.hover();
    await message.getByRole('button', { name, exact: true }).click();
}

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
    mira = await createCharacter(page, 'Mira', GREETING);
    await connectLlamaCpp(page, mock.url, { streaming: true });
    await pick(page, /Start New with/, 'Mira');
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
    await expect(box).toHaveText('Type a message');

    await use(last, 'Regenerate');
    await expect(last).toContainText('Mock reply 2.');
    await use(last, 'Swipe right');
    await expect(last).toContainText('Mock reply 3.');
    await use(last, 'Swipe left');
    await expect(last).toContainText('Mock reply 2.');

    next = ' And more';
    await use(last, 'Continue');
    await expect(last).toContainText('Mock reply 2. And more 4.');
    await expect(messages).toHaveCount(3);
});

test('past the last version of a message of the user’s or of the first message, the next one is written in its place', async ({ page }) => {
    const { messages, last, box } = chatOf(page);
    /** @param {Locator} message */
    const written = message => message.getByRole('textbox', { name: 'New message', exact: true });
    const asked = () => mock.log.filter(({ url }) => url.startsWith('/completion')).length;
    await send(page, 'Hello.');
    await expect(last).toContainText('Mock reply 1.');
    const mine = messages.nth(1);

    // Only the page has it: leaving it is back at the line as it was.
    await use(mine, 'Swipe right');
    await expect(written(mine)).toBeFocused();
    await expect(messages).toHaveCount(2);
    await expect(mine).toContainText('2 of 2');
    await use(mine, 'Swipe left');
    await expect(messages).toHaveCount(3);
    await expect(mine).toContainText('Hello.');
    await use(mine, 'Swipe right');
    await use(mine, 'Done');
    await expect(messages).toHaveCount(3);

    // Nothing is sent from the text box under it.
    await use(mine, 'Swipe right');
    await page.keyboard.type('Good day.');
    await send(page, 'Elsewhere.');
    await expect(page.getByText('Press Done to send the new message, or cancel it, first.')).toBeVisible();
    await expect(box).toHaveText('Elsewhere.');
    await expect(messages).toHaveCount(2);
    expect(asked()).toBe(1);

    await use(mine, 'Done');
    await expect(last).toContainText('Mock reply 2.');
    await expect(messages).toHaveCount(3);
    await expect(mine).toContainText('Good day.');
    await expect(mine).toContainText('2 of 2');
    await use(mine, 'Swipe left');
    await expect(last).toContainText('Mock reply 1.');
    await expect(mine).toContainText('Hello.');

    // The first message gets no reply.
    const greeting = messages.first();
    await use(greeting, 'Swipe right');
    await expect(messages).toHaveCount(1);
    await page.keyboard.type('Mira is late.');
    await use(greeting, 'Done');
    await expect(written(greeting)).toBeHidden();
    await expect(greeting).toContainText('Mira is late.');
    await expect(greeting).toContainText('2 of 2');
    await use(greeting, 'Swipe left');
    await expect(messages).toHaveCount(3);
    await expect(greeting).toContainText(GREETING);
    expect(asked()).toBe(2);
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
    await use(last, 'Delete Failure');
    await expect(last).not.toContainText('No reply:');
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

test('an edit is kept by Done, and put back by Cancel or Escape, with Undo', async ({ page }) => {
    const { messages, undo } = chatOf(page);
    await send(page, 'First.');
    const mine = messages.nth(1);
    await expect(messages.last()).toContainText('Mock reply 1.');
    const editor = mine.getByRole('textbox', { name: 'Edit message' });
    const type = async (/** @type {string} */ text) => {
        await use(mine, 'Edit');
        await expect(editor).toBeFocused();
        await page.keyboard.press('End');
        await page.keyboard.type(text);
    };

    await type(' Then more.');
    await page.keyboard.press('Escape');
    await expect(editor).toBeHidden();
    await expect(mine).not.toContainText('Then more.');
    await undo.click();
    await expect(editor).toHaveText('First. Then more.');
    await use(mine, 'Done');
    await expect(editor).toBeHidden();
    await expect(mine).toContainText('First. Then more.');

    await type(' No.');
    await use(mine, 'Cancel');
    await expect(editor).toBeHidden();
    await expect(mine).not.toContainText('No.');
});

test('a bookmark is set and removed in a message’s row, which shows it in every window and after a reload', async ({ page }) => {
    const { messages, undo } = chatOf(page);
    await send(page, 'First.');
    await expect(messages.last()).toContainText('Mock reply 1.');
    const mine = messages.nth(1);
    const set = mine.getByRole('button', { name: 'Bookmark', exact: true });
    const remove = mine.getByRole('button', { name: 'Remove Bookmark', exact: true });
    const drawn = (/** @type {Locator} */ button) =>
        button.locator('[data-icon]').evaluate((icon) => [icon.getAttribute('data-icon'), getComputedStyle(icon).fontWeight]);
    const other = await page.context().newPage();
    await testSetup.awaitST({ page: other });
    await pick(other, /Go to Last Message with/, 'Mira');
    const theirs = chatOf(other).messages.nth(1);
    await expect(theirs).toContainText('First.');
    await page.bringToFront();

    // An outline while there is none, from the font that has outlines; the same button then, with focus still.
    await mine.hover();
    expect(await drawn(set)).toEqual(['bookmark-empty', '400']);
    expect(await page.evaluate(() => document.fonts.check('400 16px st-icons', '\uf02e'))).toBe(true);
    const row = (await mine.boundingBox())?.height;
    await set.focus();
    await page.keyboard.press('Enter');
    await expect(remove).toBeFocused();
    expect(await drawn(remove)).toEqual(['bookmark', '900']);
    await expect(mine).toContainText('Bookmark: Bookmark 1');
    await expect(set).toHaveCount(0);
    await expect(theirs).toContainText('Bookmark: Bookmark 1');
    await expect(theirs.getByRole('button', { name: 'Remove Bookmark', exact: true })).toHaveCount(1);

    await page.reload();
    await expect(mine).toContainText('Bookmark: Bookmark 1', { timeout: 30000 });
    await use(mine, 'Remove Bookmark');
    await expect(mine).not.toContainText('Bookmark:');
    await expect(set).toHaveCount(1);
    await expect(theirs).not.toContainText('Bookmark:');
    expect((await mine.boundingBox())?.height).toBe(row);
    await undo.click();
    await expect(mine).toContainText('Bookmark: Bookmark 1');
    await expect(theirs).toContainText('Bookmark: Bookmark 1');
    await other.close();
});

test('a deleted message comes back with Undo, in its place', async ({ page }) => {
    const { messages, undo } = chatOf(page);
    await send(page, 'First.');
    await expect(messages.last()).toContainText('Mock reply 1.');
    await use(messages.nth(1), 'Delete this message');
    await expect(messages).toHaveCount(2);
    await undo.click();
    await expect(messages).toHaveCount(3);
    await expect(messages.nth(1)).toContainText('First.');
    await expect(undo).toBeHidden();
});

test('another version of an earlier reply ends the line there, and the first one keeps what followed it', async ({ page }) => {
    const { messages, last } = chatOf(page);
    await send(page, 'First.');
    await expect(last).toContainText('Mock reply 1.');
    await send(page, 'Second.');
    await expect(last).toContainText('Mock reply 2.');
    const reply = messages.nth(2);
    await use(reply, 'Swipe right');
    await expect(reply).toContainText('Mock reply 3.');
    await expect(messages).toHaveCount(3);
    // Written to what was above it alone.
    const prompt = String(/** @type {any} */ (mock.log.findLast(({ url }) => url.startsWith('/completion'))?.body ?? {}).prompt);
    expect(prompt).toContain('First.');
    expect(prompt).not.toContain('Second.');

    await use(reply, 'Swipe left');
    await expect(reply).toContainText('Mock reply 1.');
    await expect(messages).toHaveCount(5);
    await expect(last).toContainText('Mock reply 2.');
    await page.reload();
    await expect(messages).toHaveCount(5);
    await expect(reply).toContainText('1 of 2');
});

test('a message is deleted with what follows it, in one, and Undo brings all of it back', async ({ page }) => {
    const { messages, last, undo } = chatOf(page);
    await send(page, 'First.');
    await expect(last).toContainText('Mock reply 1.');
    await send(page, 'Second.');
    await expect(last).toContainText('Mock reply 2.');
    const menu = async (/** @type {Locator} */ message) => {
        await message.hover();
        await message.getByRole('button', { name: 'More', exact: true }).click();
        return page.getByRole('menuitem', { name: /^Delete/ }).filter({ visible: true });
    };
    await expect(await menu(last)).toHaveText(['Delete']);
    await page.keyboard.press('Escape');
    const items = await menu(messages.nth(1));
    await expect(items).toHaveText(['Delete this message', 'Delete From Here']);
    await items.last().click();
    await expect(messages).toHaveCount(1);
    await undo.click();
    await expect(messages).toHaveCount(5);
    await expect(messages.nth(1)).toContainText('First.');
    await expect(last).toContainText('Mock reply 2.');
});

test('a greeting is edited and swiped like any message, and what followed it comes back', async ({ page }) => {
    const { messages, last } = chatOf(page);
    await createCharacter(page, 'Nell', GREETING, 'You are late, says Nell.');
    await newTabButton(page).click();
    await pick(page, /Start New with/, 'Nell');
    await expect(last).toContainText(GREETING);
    await use(last, 'Edit');
    await expect(last.getByRole('textbox', { name: 'Edit message' })).toBeFocused();
    await page.keyboard.press('End');
    await page.keyboard.type(' And glad.');
    await use(last, 'Done');
    await expect(last).toContainText('This is Nell’s greeting.');
    await use(last, 'Change Here Only');
    await expect(last).toContainText(`${GREETING} And glad.`);
    await expect(messages).toHaveCount(1);

    await send(page, 'Hello.');
    await expect(last).toContainText('Mock reply 1.');
    const greeting = messages.first();
    const edited = `${GREETING} And glad.`;
    await use(greeting, 'Swipe right');
    await expect(messages).toHaveCount(1);
    await expect(greeting).not.toContainText(edited);
    await use(greeting, 'Swipe left');
    await expect(messages).toHaveCount(3);
    await expect(greeting).toContainText(edited);
    await expect(last).toContainText('Mock reply 1.');
});

test('an edit of a character’s greeting can change the character’s too, and Undo takes that back', async ({ page }) => {
    const { messages, last, undo } = chatOf(page);
    const greeting = messages.first();
    const editor = greeting.getByRole('textbox', { name: 'Edit message' });
    const changed = `${GREETING} Sit.`;
    const edit = async () => {
        await use(greeting, 'Edit');
        await expect(editor).toBeFocused();
        await page.keyboard.press('End');
        await page.keyboard.type(' Sit.');
        await use(greeting, 'Done');
        await expect(greeting).toContainText('This is Mira’s greeting.');
    };

    // Nothing is changed until it is said: Cancel leaves both, and Undo goes on with the edit.
    await edit();
    await use(greeting, 'Cancel');
    await expect(editor).toBeHidden();
    await expect(greeting).not.toContainText('Sit.');
    await undo.click();
    await expect(editor).toHaveText(changed);
    await use(greeting, 'Done');
    await use(greeting, 'Change Character’s Greeting');
    await expect(editor).toBeHidden();
    await expect(greeting).toContainText(changed);
    await expect(greeting).not.toContainText('This is Mira’s greeting.');
    await undo.click();
    await expect(greeting).not.toContainText('Sit.');
    await expect(greeting).toContainText(GREETING);

    // Written under, it still is the character’s while it says the same.
    await send(page, 'Hello.');
    await expect(last).toContainText('Mock reply 1.');
    await edit();
    await use(greeting, 'Change Character’s Greeting');
    await expect(greeting).toContainText(changed);
    await expect(messages).toHaveCount(3);
    await newTabButton(page).click();
    await pick(page, /Start New with/, 'Mira');
    await expect(chatOf(page).messages).toHaveCount(1);
    await expect(chatOf(page).last).toContainText(changed);
});

test('the greeting asked about is the one shown, of whoever says it, and another window follows', async ({ page }) => {
    const { messages } = chatOf(page);
    const greeting = messages.first();
    const editor = greeting.getByRole('textbox', { name: 'Edit message' });
    const nell = await createCharacter(page, 'Nell', 'You are late, says Nell.', 'Nell waves.');
    const add = async (/** @type {string} */ text) => {
        await use(greeting, 'Edit');
        await expect(editor).toBeFocused();
        await page.keyboard.press('End');
        await page.keyboard.type(text);
    };
    const top = async () => (await greeting.boundingBox())?.y;
    const height = async () => (await greeting.boundingBox())?.height;

    // A start with two characters: each greeting is its own character’s.
    await beginWith(page, [mira, nell]);
    await expect(greeting).toContainText(GREETING);
    const other = await page.context().newPage();
    await testSetup.awaitST({ page: other });
    await pick(other, /Start New with/, 'Nell');
    const theirs = chatOf(other).messages.first();
    await expect(theirs).toContainText('You are late, says Nell.');
    await page.bringToFront();
    await use(greeting, 'Swipe right');
    await expect(greeting).toContainText('You are late, says Nell.');

    // Nothing moves as the question comes and goes.
    const [readAt, readTall] = [await top(), await height()];
    await add(' Come in.');
    const tall = await height();
    await use(greeting, 'Done');
    await expect(greeting).toContainText('This is Nell’s greeting.');
    expect([await top(), await height()]).toEqual([readAt, tall]);
    await use(greeting, 'Change Character’s Greeting');
    await expect(greeting).toContainText('You are late, says Nell. Come in.');
    await expect(editor).toBeHidden();
    expect([await top(), await height()]).toEqual([readAt, readTall]);
    // Where only she is, the same greeting has changed, with nothing loaded again.
    await expect(theirs).toContainText('You are late, says Nell. Come in.');

    // Her other greeting and Mira’s are as they were; one changed only here is no longer asked about.
    await use(greeting, 'Swipe right');
    await expect(greeting).toContainText('Nell waves.');
    await add(' Twice.');
    await use(greeting, 'Done');
    await use(greeting, 'Change Here Only');
    await expect(greeting).toContainText('Nell waves. Twice.');
    await add(' Thrice.');
    await use(greeting, 'Done');
    await expect(greeting).toContainText('Nell waves. Twice. Thrice.');
    await expect(editor).toBeHidden();
    await other.bringToFront();
    await use(theirs, 'Swipe right');
    await expect(theirs).toContainText('Nell waves.');
    await expect(theirs).not.toContainText('Twice.');
    await other.close();
});

test('a click on a character goes to the last point with them, or starts a chat', async ({ page }) => {
    const { last } = chatOf(page);
    await createCharacter(page, 'Oren', 'Oren nods.');
    await send(page, 'To Mira.');
    await expect(last).toContainText('Mock reply 1.');
    const click = async (/** @type {string} */ name) => {
        await openCharactersPage(page);
        await characterRows(page).locator('.character_select', { hasText: name }).first().click();
    };
    await click('Oren');
    await expect(last).toContainText('Oren nods.');
    await click('Mira');
    await expect(last).toContainText('Mock reply 1.');
});

test('what is erased for good leaves the device', async ({ page }) => {
    const { last } = chatOf(page);
    await send(page, 'A secret.');
    await expect(last).toContainText('Mock reply 1.');
    const kept = () => page.evaluate(async () => {
        const { name } = /** @type {IDBDatabaseInfo} */ ((await indexedDB.databases()).find(each => each.name?.startsWith('st-kept:')));
        const read = (/** @type {IDBRequest} */ request) => new Promise((resolve, reject) => {
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        const db = await read(indexedDB.open(/** @type {string} */ (name)));
        const all = await read(db.transaction('entities').objectStore('entities').getAll());
        db.close();
        return JSON.stringify(all);
    });
    await expect.poll(kept).toContain('A secret.');
    await page.evaluate(async (character) => {
        const { actingSession, connected } = await import('/ui/entry.js');
        const { act } = connected.session;
        const session = actingSession();
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const answer = await fetch('/api/ui/states.of', { method: 'POST', headers, body: JSON.stringify({ character, limit: 1 }) });
        const [{ history }] = (await answer.json()).value.states;
        for (const [type, payload] of /** @type {[string, object][]} */ ([['messages.delete', { history, message: null, what: 'swipe', how: 'inPlace' }], ['bin.emptyAll', {}]])) {
            const done = await act(session, type, payload);
            if (!done.ok) throw new Error(done.error);
        }
    }, mira);
    await expect.poll(kept).not.toContain('A secret.');
});

test('a picture is sent along, a note goes into the prompt, and the model writes for the user', async ({ page }) => {
    const { messages, last, box, stop } = chatOf(page);
    const tab = page.locator('.page-tab[data-page=chat]').filter({ visible: true });
    const boxMenu = async (/** @type {string} */ name) => {
        await tab.getByRole('button', { name: 'More', exact: true }).last().click();
        await page.getByRole('menuitem', { name, exact: true }).click();
    };
    const chooser = page.waitForEvent('filechooser');
    await boxMenu('Attach Files');
    const buffer = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    await (await chooser).setFiles({ name: 'dot.png', mimeType: 'image/png', buffer });
    await expect(tab.getByRole('button', { name: 'Remove dot.png' })).toBeVisible();
    await page.reload();
    await expect(tab.getByRole('button', { name: 'Remove dot.png' })).toBeVisible();
    await send(page, 'Look.');
    await expect(last).toContainText('Mock reply 1.');
    await expect(messages.nth(1).getByRole('img', { name: 'dot.png' })).toBeVisible();
    await expect(tab.getByRole('button', { name: 'Remove dot.png' })).toHaveCount(1);

    const dialog = page.getByRole('dialog').filter({ visible: true });
    await boxMenu('Add Author’s Note');
    await last.getByRole('textbox', { name: 'Text' }).click();
    await page.keyboard.type('It is raining.');
    await box.click();
    await expect(last.getByRole('button', { name: 'Note: It is raining.' })).toBeVisible();
    await boxMenu('In Effect');
    await expect(page.getByRole('button', { name: 'Note: It is raining.' })).toHaveCount(2);
    await page.keyboard.press('Escape');
    await boxMenu('Next Prompt');
    await expect(dialog).toContainText('It is raining.');
    await page.keyboard.press('Escape');

    await expect(stop).toBeHidden();
    await boxMenu('Impersonate');
    await expect(box).toHaveText('Mock reply 2.');
    await expect(messages).toHaveCount(3);
});

test('a second chat with a character begins with the greeting too', async ({ page }) => {
    const { messages, last } = chatOf(page);
    await send(page, 'One.');
    await expect(last).toContainText('Mock reply 1.');
    await newTabButton(page).click();
    await pick(page, /Start New with/, 'Mira');
    await expect(messages).toHaveCount(1);
    await send(page, 'Two.');
    await expect(last).toContainText('Mock reply 2.');
    await expect(messages).toHaveCount(3);
    await expect(messages.first()).toContainText(GREETING);
});

test('a long chat can be scrolled up from its end, and stays there while a reply is written', async ({ page }) => {
    const { messages, last, stop } = chatOf(page);
    await send(page, 'First.');
    await expect(last).toContainText('Mock reply 1.');
    await page.evaluate(async (character) => {
        const { actingSession, connected } = await import('/ui/entry.js');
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
        const added = await connected.session.act(actingSession(), 'messages.add', { history, after: at, messages: lines });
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

// In Firefox, which is where a view moved up to fit shorter content is told as a scroll only after the content grew back.
test('a chat at its end stays there while a message is edited, and what is above one edited further up stays', async ({ playwright, baseURL }) => {
    const firefox = await playwright.firefox.launch();
    try {
        const page = await (await firefox.newContext({ baseURL })).newPage();
        await testSetup.awaitST({ page });
        await pick(page, /Start New with/, 'Mira');
        await expect(chatOf(page).last).toContainText(GREETING);
        await staysAtItsEnd(page);
    } finally {
        await firefox.close();
    }
});

/** @param {Page} page */
async function staysAtItsEnd(page) {
    const { messages, last } = chatOf(page);
    await send(page, 'First.');
    await expect(last).toContainText('Mock reply 1.');
    await page.evaluate(async (character) => {
        const { actingSession, connected } = await import('/ui/entry.js');
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const answer = await fetch('/api/ui/states.of', {
            method: 'POST',
            headers,
            body: JSON.stringify({ character, limit: 1 }),
        });
        const [{ history, at }] = (await answer.json()).value.states;
        const lines = Array.from({ length: 30 }, (_, i) => ({ text: `Line ${i}.\n\nMore of line ${i}.\n\nThe rest of it.` }));
        const added = await connected.session.act(actingSession(), 'messages.add', { history, after: at, messages: lines });
        if (!added.ok) throw new Error(added.error);
    }, mira);
    await expect(last).toContainText('Line 29.');
    const feed = page.locator('.page-tab[data-page=chat]').filter({ visible: true }).getByRole('feed', { name: 'Messages' });
    /** How far the view is from the end of the chat, in pixels. */
    const short = () => feed.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight);
    const topOf = (/** @type {Locator} */ message) => message.evaluate((element) => element.getBoundingClientRect().top);
    await expect.poll(short).toBeLessThanOrEqual(1);

    // The last one, then the one above it, all of which is in view: pointing at one that isn't scrolls to it. Each is as
    // tall as several lines, which an empty editor isn't.
    for (const edited of [last, messages.nth(-2)]) {
        const editor = edited.getByRole('textbox', { name: 'Edit message' });
        await use(edited, 'Edit');
        await expect(editor).toBeFocused();
        // Looked at once a frame is drawn: an editor taller than the text is followed as the frame is.
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve))));
        expect(await short()).toBeLessThanOrEqual(1);
        await page.keyboard.press('ControlOrMeta+End');
        for (let i = 0; i < 3; i++) await page.keyboard.press('Enter');
        await page.keyboard.type('And a line.');
        await expect(editor).toContainText('And a line.');
        await expect.poll(short).toBeLessThanOrEqual(1);
        await use(edited, 'Done');
        await expect(editor).toBeHidden();
        await expect.poll(short).toBeLessThanOrEqual(1);
    }

    // Away from the end, the message edited and those above it stay where they are.
    const further = messages.nth(-8);
    await further.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await expect.poll(short).toBeGreaterThan(100);
    const [top, above] = [await topOf(further), await topOf(messages.nth(-9))];
    await use(further, 'Edit');
    await expect(further.getByRole('textbox', { name: 'Edit message' })).toBeFocused();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('And a line.');
    expect([await topOf(further), await topOf(messages.nth(-9))]).toEqual([top, above]);
    await use(further, 'Cancel');
    await expect(further.getByRole('textbox', { name: 'Edit message' })).toBeHidden();
    expect([await topOf(further), await topOf(messages.nth(-9))]).toEqual([top, above]);
}

test('an edit is saved to a new branch: the message and what followed it stay, and Undo goes back to them', async ({ page }) => {
    const { messages, last, undo, box } = chatOf(page);
    await send(page, 'One.');
    await expect(last).toContainText('Mock reply 1.');

    const mine = messages.nth(1);
    await use(mine, 'Edit');
    await expect(mine.getByRole('textbox', { name: 'Edit message' })).toBeFocused();
    await page.keyboard.press('End');
    await page.keyboard.type(' Or two.');
    await use(mine, 'Save to New Branch');
    await expect(messages).toHaveCount(2);
    await expect(last.getByRole('textbox')).toHaveCount(0);
    await expect(last).toContainText('One. Or two.');
    await expect(last).toContainText('2 of 2');
    await expect(box).toBeFocused();
    await undo.click();
    await expect(messages).toHaveCount(3);
    await expect(messages.nth(1)).toContainText('One.');
    await expect(messages.nth(1)).not.toContainText('Or two.');
    await expect(last).toContainText('Mock reply 1.');

    // The last one, by its key: another swipe of it.
    await use(last, 'Edit');
    await expect(last.getByRole('textbox', { name: 'Edit message' })).toBeFocused();
    await page.keyboard.press('End');
    await page.keyboard.type(' Indeed.');
    await page.keyboard.press('ControlOrMeta+Shift+Enter');
    await expect(last.getByRole('textbox')).toHaveCount(0);
    await expect(last).toContainText('Mock reply 1. Indeed.');
    await expect(last).toContainText('2 of 2');
    await expect(messages).toHaveCount(3);
    await use(last, 'Swipe left');
    await expect(last).toContainText('1 of 2');
    await expect(last).not.toContainText('Indeed.');
});

test('a message under two replies asks whether it is edited for both, and is changed as chosen', async ({ page }) => {
    const { messages, last } = chatOf(page);
    await send(page, 'One.');
    await expect(last).toContainText('Mock reply 1.');
    await use(last, 'Swipe right');
    await expect(last).toContainText('Mock reply 2.');

    const asked = messages.nth(1);
    await use(asked, 'Edit');
    await asked.getByRole('textbox', { name: 'Edit message' }).click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Two.');
    await use(asked, 'Done');
    await expect(asked).toContainText('This is also part of 1 other line.');
    await use(asked, 'Change in This Line Only');
    await expect(asked).toContainText('Two.');
    await expect(asked.getByRole('textbox')).toHaveCount(0);
    await expect(last).toContainText('Mock reply 2.');
    await use(asked, 'Swipe left');
    await expect(messages.nth(1)).toContainText('One.');
    await expect(last).toContainText('Mock reply 1.');
});

test('deleting a character asks what goes along, and Undo brings all of it back', async ({ page }) => {
    const { messages, last } = chatOf(page);
    await send(page, 'One.');
    await expect(last).toContainText('Mock reply 1.');
    const remove = async () => {
        await page.keyboard.press('ControlOrMeta+Shift+P');
        await page.keyboard.type('Delete Character');
        await page.getByRole('option', { name: /Delete Character/ }).first().click();
    };
    const dialog = page.getByRole('dialog', { name: 'Delete Mira' });
    await remove();
    await expect(dialog.getByRole('checkbox', { name: '3 messages where nobody else ever was' })).toBeChecked();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(messages).toHaveCount(3);

    await remove();
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(messages.filter({ hasText: 'One.' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(messages).toHaveCount(3);
    await expect(last).toContainText('Mock reply 1.');
});

test('somebody is added and asked by a command, a scenario applies, and other commands are held back', async ({ page }) => {
    const { messages, last, box, undo } = chatOf(page);
    const tab = page.locator('.page-tab[data-page=chat]').filter({ visible: true });
    const boxMenu = async (/** @type {string} */ name) => {
        await tab.getByRole('button', { name: 'More', exact: true }).last().click();
        await page.getByRole('menuitem', { name, exact: true }).click();
    };
    const dialog = page.getByRole('dialog').filter({ visible: true });
    const chat = await startOpenAICompat({ reply: 'Said over there.' });
    try {
        await connectOpenAICompat(page, chat.url);
        await createCharacter(page, 'Oren', 'Oren nods.');
        await boxMenu('Add Character');
        await dialog.getByRole('combobox').fill('Oren');
        await page.getByRole('option', { name: 'Oren', exact: true }).filter({ visible: true }).click();
        await expect(last.getByRole('button', { name: /^Oren added/ })).toBeVisible();
        await undo.click();
        await expect(last.getByRole('button', { name: /^Oren added/ })).toBeHidden();
        await boxMenu('Add Character');
        await dialog.getByRole('combobox').fill('Oren');
        await page.getByRole('option', { name: 'Oren', exact: true }).filter({ visible: true }).click();
        await expect(last.getByRole('button', { name: /^Oren added/ })).toBeVisible();

        await boxMenu('Add Scenario, Prompt or CFG Override');
        await dialog.getByRole('button', { name: /^Scenario/ }).click();
        await last.getByRole('textbox').last().click();
        await page.keyboard.type('A boat at night.');
        await box.click();

        await send(page, '/setvar key=x 1');
        await expect(tab.getByRole('button', { name: 'Send Anyway' })).toBeVisible();
        await expect(box).toHaveText('/setvar key=x 1');
        await expect(messages).toHaveCount(1);
        await box.click();
        await page.keyboard.press('Control+a');
        await page.keyboard.type('/trigger oren');
        await page.keyboard.press('Enter');
        await expect(last).toContainText('Said over there.');
        await expect(last).toHaveAttribute('ch_name', 'Oren');
        await expect(box).toHaveText('Type a message');
        const prompt = JSON.stringify(chat.log.findLast(({ url }) => url.endsWith('/chat/completions'))?.body.messages);
        expect(prompt).toContain('A boat at night.');
        expect(prompt).not.toContain('/setvar');

        await page.reload();
        await expect(messages).toHaveCount(2);
        await expect(messages.first().getByRole('button', { name: /^Oren added/ })).toBeHidden();
        await boxMenu('In Effect');
        await page.getByRole('button', { name: 'Oren', exact: true }).and(page.locator(':not(.rail-entry)')).filter({ visible: true }).last().click();
        await expect(messages.first().getByRole('button', { name: /^Oren added/ })).toBeVisible();
    } finally {
        await chat.close();
    }
});

test('each tab is in its own chat, and the last point with a character is found again', async ({ page }) => {
    const { box, messages } = chatOf(page);
    await createCharacter(page, 'Oren', 'Oren nods.');
    await send(page, 'To Mira.');
    await expect(messages.last()).toContainText('Mock reply 1.');
    await box.click();
    await page.keyboard.type('Unsent to Mira');

    await newTabButton(page).click();
    await pick(page, /Start New with/, 'Oren');
    await expect(messages).toHaveCount(1);
    await expect(messages.last()).toContainText('Oren nods.');
    await expect(box).toHaveText('Type a message');

    await windowTabs(page).filter({ hasText: 'Mira' }).click();
    await expect(messages).toHaveCount(3);
    await expect(box).toHaveText('Unsent to Mira');

    await newTabButton(page).click();
    await pick(page, /Go to Last Message with/, 'Mira');
    await expect(messages).toHaveCount(3);
    await expect(messages.nth(1)).toContainText('To Mira.');
});
