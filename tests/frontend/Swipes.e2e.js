import { devices } from '@playwright/test';
import { test, expect } from './fixtures.js';
import { actionAnswered, betweenConnection } from './connection.js';
import { beginWith, createCharacters, messagesIn, storedCharacter, testSetup } from './frontent-test-utils.js';
import { cardToGreetingsModel } from '../../src/greeting-list.js';
import { greetingsList, heldWarning, listAdd, listDelete, listEdit, listToggleDefault, openGreetingsList, openVersions, rowAction, rowEditor, rowText, rowWithText, swipeRows } from './swipes-list.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/** @typedef {import('@playwright/test').Page} Page */

/** @param {Page} page @param {string} character */
const storedModel = async (page, character) => cardToGreetingsModel(await storedCharacter(page, character));

/** @param {Page} page @param {string} name @param {string[]} greetings @returns {Promise<string>} its id */
async function createCharacter(page, name, greetings) {
    const [character] = await createCharacters(page, [name], { greetings });
    return character;
}

const list = greetingsList;
const rows = swipeRows;
/** @param {Page} page */
const place = page => list(page).locator('[data-kit=note]').first();
/** @param {Page} page @param {number} n */
const article = (page, n) => list(page).getByRole('article', { name: new RegExp(`^#${n}(\\s|$)`) });
/** @param {Page} page */
const selectByNumber = page => list(page).getByRole('spinbutton', { name: 'Select by number' });

test.describe('the versions of a message', () => {
    test.beforeEach(testSetup.awaitST);

    test('the list opens at the one shown and switches to another', async ({ page }) => {
        await beginWith(page, [await createCharacter(page, 'Alt', ['Hello *there*.', 'Second **bold**.', 'Third.'])]);
        const first = messagesIn(page).first();
        await openVersions(first);
        await expect(rows(page)).toHaveCount(3);
        await expect(place(page)).toHaveText('#1 of 3');
        await expect(rows(page).nth(0).locator('[data-kit=badge]')).toContainText(['Current']);
        await expect(rowText(rows(page).nth(0)).locator('em')).toHaveText('there');
        await expect(rowText(rows(page).nth(1)).locator('strong')).toHaveText('bold');
        await expect(rows(page).nth(0)).toContainText(/\d+ tokens/);

        await rows(page).nth(2).getByRole('button', { name: 'Switch' }).click();
        await expect(list(page)).toBeHidden();
        await expect(first).toContainText('Third.');
        await openVersions(first);
        await expect(place(page)).toHaveText('#3 of 3');
    });

    test('are found by number and by their words', async ({ page }) => {
        const greetings = Array.from({ length: 60 }, (_, n) => `Alternative ${n + 1}.${n === 30 ? ' A red Lighthouse.' : n % 10 === 0 && n > 0 ? ' A lighthouse.' : ''}`);
        await beginWith(page, [await createCharacter(page, 'AltSearch', greetings)]);
        const first = messagesIn(page).first();
        await openVersions(first);
        const search = list(page).getByRole('searchbox', { name: 'Search' });
        const found = list(page).locator('[data-kit=status]');
        await search.pressSequentially('lighth');
        await expect(found).toHaveText('5 matches');
        await expect(rows(page)).toHaveCount(5);
        await search.fill('red LIGHTHOUSE');
        await expect(found).toHaveText('1 match');
        await expect(rowText(article(page, 31)).locator('.match')).toHaveText(['red', 'Lighthouse']);
        await selectByNumber(page).fill('40');
        await selectByNumber(page).press('Tab');
        await expect(search).toHaveValue('');
        await expect(article(page, 40)).toBeInViewport();
        await selectByNumber(page).fill('12');
        await selectByNumber(page).press('Enter');
        await expect(list(page)).toBeHidden();
        await expect(first).toContainText('Alternative 12.');
    });

    test('are there after a reload before the server answers', async ({ page }) => {
        const between = await betweenConnection(page);
        await page.reload();
        await testSetup.awaitST({ page });
        await beginWith(page, [await createCharacter(page, 'AltKept', ['A.', 'B.'])]);
        await openVersions(messagesIn(page).first());
        await expect(rows(page)).toHaveCount(2);
        await page.keyboard.press('Escape');
        await expect.poll(() => page.evaluate(() => new Promise((resolve) => {
            const request = indexedDB.open('st-swipes');
            request.onsuccess = () => {
                const all = request.result.transaction('seen').objectStore('seen').getAll();
                all.onsuccess = () => resolve(all.result.length);
            };
        }))).toBeGreaterThan(0);

        await page.reload();
        await testSetup.awaitST({ page });
        /** @type {() => void} */
        let release = () => {};
        const held = new Promise(resolve => { release = () => resolve(undefined); });
        between.onAction = action => (action.type === 'swipes.open' ? held.then(() => {}) : undefined);
        await openVersions(messagesIn(page).first());
        await expect(rows(page)).toHaveCount(2);
        await expect(rowText(rows(page).nth(1))).toContainText('B.');
        release();
    });
});

test.describe('the greetings of a character', () => {
    test.beforeEach(testSetup.awaitST);

    test('are edited, reordered, added, deleted, and one is the default', async ({ page }) => {
        const g = ['Zero', 'One', 'Two', 'Three'];
        const character = await createCharacter(page, 'AltGreet', g);
        const stored = async () => (await storedModel(page, character)).greetings;
        await openGreetingsList(page, character, 4);
        await listEdit(page, 1, 'One *edited*');
        await rows(page).nth(1).getByRole('button', { name: 'Done' }).click();
        await expect(rowText(rows(page).nth(1)).locator('em')).toHaveText('edited');
        await expect.poll(stored).toEqual([g[0], 'One *edited*', g[2], g[3]]);

        // A click on a word edits there.
        await rowText(rows(page).nth(2)).getByText('Two').click({ position: { x: 1, y: 5 } });
        await expect(rowEditor(rows(page).nth(2))).toBeFocused();
        await page.keyboard.type('Just ');
        await expect.poll(async () => (await stored())[2]).toBe('Just Two');
        await rows(page).nth(2).getByRole('button', { name: 'Done' }).click();

        // The last article may be scrolled below the feed, where a press would land outside the dialog and close it.
        const handle = rows(page).nth(3).locator('[data-part=drag]');
        await handle.scrollIntoViewIfNeeded();
        const feed = list(page).getByRole('feed');
        const from = await handle.boundingBox();
        const view = await feed.boundingBox();
        if (!from || !view) throw new Error('no boxes');
        await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
        await page.mouse.down();
        // Each move near the feed's top edge scrolls it, until the first article is at the top.
        await expect.poll(async () => {
            await page.mouse.move(view.x + 30, view.y + 10, { steps: 8 });
            return feed.evaluate(element => element.scrollTop);
        }).toBe(0);
        await page.mouse.move(view.x + 30, view.y + 5);
        await page.mouse.up();
        await expect.poll(stored).toEqual([g[3], g[0], 'One *edited*', 'Just Two']);
        await rowAction(rows(page).nth(0), 'Move down');
        await expect.poll(stored).toEqual([g[0], g[3], 'One *edited*', 'Just Two']);

        await listToggleDefault(page, 3);
        await expect.poll(async () => (await storedModel(page, character)).defaultIndex).toBe(3);
        await expect(rows(page).nth(3).locator('[data-kit=badge]')).toContainText(['Default']);

        const emptied = rows(page).nth(2);
        await rowAction(emptied, 'Edit');
        await rowEditor(emptied).fill('');
        await expect(heldWarning(emptied)).toHaveText(/a greeting can’t be empty/);
        await listDelete(page, 2);
        await expect(rows(page)).toHaveCount(3);
        expect(await listAdd(page, 'Four')).toMatchObject({ stored: 'Four' });
        await expect(rows(page)).toHaveCount(4);
        expect(await stored()).toEqual([g[0], g[3], 'Just Two', 'Four']);
    });

    test('one shows in the tab whose first character it is of, and elsewhere says why not', async ({ page }) => {
        const character = await createCharacter(page, 'AltShow', ['Morning.', 'Evening.', 'Night.']);
        await beginWith(page, [character]);
        await openGreetingsList(page, character, 3);
        await rows(page).nth(2).getByRole('button', { name: 'Show in the tab' }).click();
        await expect(list(page)).toBeHidden();
        await expect(messagesIn(page)).toHaveCount(1);
        await expect(messagesIn(page).first()).toContainText('Night.');

        await beginWith(page, [await createCharacter(page, 'AltOther', ['Other.'])]);
        await openGreetingsList(page, character, 3);
        await rows(page).nth(1).getByRole('button', { name: 'Show in the tab' }).click();
        await expect(rows(page).nth(1)).toContainText('Go to a tab where this character is first.');
        await expect(messagesIn(page).first()).toContainText('Other.');
    });

    test('what is typed stays when the server refuses it', async ({ page }) => {
        const between = await betweenConnection(page);
        await page.reload();
        await testSetup.awaitST({ page });
        const character = await createCharacter(page, 'AltRefused', ['Zero', 'One']);
        await openGreetingsList(page, character, 2);
        between.onAction = action => (action.type === 'swipes.write' ? { ...action, payload: { ...action.payload, character: '999999' } } : undefined);
        const row = rows(page).nth(1);
        await rowAction(row, 'Edit');
        await rowEditor(row).fill('One typed');
        await expect(row).toContainText('Not saved');
        await expect(rowEditor(row)).toHaveText('One typed');
        expect((await storedModel(page, character)).greetings).toEqual(['Zero', 'One']);
    });

    test('the same text twice isn\'t saved, and the warning leads to the other', async ({ page }) => {
        const g = ['Zero', 'One', 'Two'];
        const character = await createCharacter(page, 'ListSame', g);
        await openGreetingsList(page, character, 3);
        const row = rows(page).nth(2);
        await rowAction(row, 'Edit');
        await rowEditor(row).fill(g[0]);
        await expect(heldWarning(row)).toHaveText(/Not saved: the same as greeting 1\./);
        const stored = actionAnswered(page, 'swipes.write', payload => payload.text === `${g[0]}!`);
        await rowEditor(row).fill(`${g[0]}!`);
        await stored;
        await expect(heldWarning(row)).toHaveCount(0);
        await rowEditor(row).fill(g[1]);
        await row.getByRole('button', { name: 'Show greeting 2' }).click();
        await expect(rowText(row)).toHaveText(`${g[0]}!`);
        await expect(selectByNumber(page)).toHaveValue('2');

        await list(page).getByRole('button', { name: 'New greeting' }).click();
        const draft = list(page).locator('[data-kit=user-text-editor]');
        await draft.locator('.cm-content').fill(`${g[0]}!`);
        await list(page).getByRole('button', { name: 'Show greeting 3' }).click();
        await expect(draft).toHaveCount(0);
        await expect(rows(page)).toHaveCount(3);
    });

    test('an edit goes to its own greeting while an earlier one is deleted elsewhere', async ({ page }) => {
        const g = ['Zero', 'One', 'Two'];
        const character = await createCharacter(page, 'RowOwn', g);
        const other = await page.context().newPage();
        await testSetup.awaitST({ page: other });
        await openGreetingsList(page, character, 3);
        const row = await rowWithText(page, g[1]);
        await rowAction(row, 'Edit');
        await rowEditor(row).fill(`${g[1]} and more`);
        await openGreetingsList(other, character, 3);
        await listDelete(other, 0);
        await expect(rows(page)).toHaveCount(2);
        await expect(rowEditor(rows(page).nth(0))).toHaveText(`${g[1]} and more`);
        await expect.poll(async () => (await storedModel(page, character)).greetings).toEqual([`${g[1]} and more`, g[2]]);
    });
});

test.describe('on a phone', () => {
    const { viewport, deviceScaleFactor, isMobile, hasTouch, userAgent } = devices['Pixel 7'];
    test.use({ viewport, deviceScaleFactor, isMobile, hasTouch, userAgent });
    test.beforeEach(testSetup.awaitST);

    test('the versions open with finger-sized controls', async ({ page }) => {
        await beginWith(page, [await createCharacter(page, 'AltTap', ['First.', 'Second.'])]);
        const first = messagesIn(page).first();
        await openVersions(first);
        await expect(rows(page)).toHaveCount(2);
        const dialog = /** @type {{ x: number, width: number }} */ (await list(page).boundingBox());
        expect(dialog.x).toBeGreaterThanOrEqual(0);
        expect(dialog.x + dialog.width).toBeLessThanOrEqual(viewport.width);
        const go = await rows(page).nth(1).getByRole('button', { name: 'Switch' }).boundingBox();
        expect(go?.height).toBeGreaterThanOrEqual(44);
        await rows(page).nth(1).getByRole('button', { name: 'Switch' }).tap();
        await expect(list(page)).toBeHidden();
        await expect(first).toContainText('Second.');
    });
});
