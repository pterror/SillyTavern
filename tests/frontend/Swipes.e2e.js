import { devices } from '@playwright/test';
import { test, expect } from './fixtures.js';
import { betweenConnection, connectionLog } from './connection.js';
import { testSetup, openCharactersPage, openInfoTab, useTheme } from './frontent-test-utils.js';
import { cardToGreetingsModel } from '../../src/greeting-list.js';
import { hashGreetingText } from '../../src/greeting-ops.js';
import { windowCopy } from '../util/ui-window.js';
import { greetingsList, heldWarning, listAdd, listDelete, listEdit, listMoveToEnd, listToggleDefault, rowAction, rowEditor, rowText, swipeRows } from './swipes-list.js';

/**
 * Reloads the page and collects the values of each view in `keys` from the pushes that read it.
 * @param {import('@playwright/test').Page} page
 * @param {...string} keys
 * @returns {Promise<any[][]>} for each key
 */
async function viewsFromReload(page, ...keys) {
    const copy = windowCopy();
    const seen = keys.map(() => /** @type {any[]} */ ([]));
    connectionLog(page).onPush.add(message => {
        copy.apply(message);
        for (const root of Object.keys(message.read)) seen[keys.indexOf(root.split(' ')[1])]?.push(structuredClone(copy.entities.get(root)?.value));
    });
    await page.reload();
    await testSetup.awaitST({ page });
    return seen;
}

/**
 * A view changed while it is read starts over.
 * @template T
 * @param {T[]} parts what each push of a view had so far
 * @param {(part: T) => number} size
 * @returns {T[]} those of its last read
 */
function lastRead(parts, size) {
    const start = parts.findLastIndex((part, i) => i > 0 && size(part) < size(parts[i - 1]));
    return parts.slice(Math.max(start, 0));
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {string[]} greetings
 * @returns {Promise<string>}
 */
async function createCharacter(page, name, greetings) {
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
 * @param {string} avatar
 * @param {{ switchMenu?: boolean }} [options]
 */
async function openCharacter(page, avatar, { switchMenu = true } = {}) {
    await page.evaluate(async ({ avatar, switchMenu }) => {
        // @ts-ignore
        await stTest.context().getCharacters();
        const { selectCharacterByAvatar } = await import('/script.js');
        await selectCharacterByAvatar(avatar, { switchMenu });
    }, { avatar, switchMenu });
    await expect.poll(() => page.evaluate(() => {
        // @ts-ignore
        return typeof stTest.context().chat[0]?.node_id;
    }), { timeout: 15000 }).toBe('string');
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function storedModel(page, avatar) {
    const card = await page.evaluate(async (avatar) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const response = await fetch('/api/characters/get', { method: 'POST', headers, body: JSON.stringify({ avatar_url: avatar }) });
        return response.json();
    }, avatar);
    return cardToGreetingsModel(card);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function pageModel(page, avatar) {
    // @ts-ignore
    const card = await page.evaluate((avatar) => JSON.parse(JSON.stringify(stTest.context().getCharacterByAvatar(avatar))), avatar);
    return cardToGreetingsModel(card);
}


/**
 * @param {import('@playwright/test').Page} page
 * @param {number} n
 */
async function swipeGo(page, n) {
    await page.evaluate(async (n) => {
        const { swipe } = await import('/script.js');
        const { siblingNameAt } = await import('/scripts/node-navigation.js');
        const { SWIPE_DIRECTION, SWIPE_SOURCE } = await import('/scripts/constants.js');
        const to = await siblingNameAt(0, n - 1);
        if (to === null) throw new Error(`no swipe #${n}`);
        await swipe(null, SWIPE_DIRECTION.RIGHT, { source: SWIPE_SOURCE.SWIPE_PICKER, forceMesId: 0, forceSibling: to });
    }, n);
}

/** @param {import('@playwright/test').Page} page */
const chatSwipe = (page, mesId = 0) => page.evaluate((mesId) => {
    // @ts-ignore
    const message = stTest.context().chat[mesId];
    // @ts-ignore
    return { id: stTest.context().siblingsOf(message).index, text: message.mes };
}, mesId);

/**
 * @param {number} i
 */
const longGreeting = i => [
    `*Greeting number ${i} begins as the morning fog lifts over the harbour.* The keeper looks up from the logbook.`,
    '"You came back," she says, setting down the pen. "I wasn\'t sure you would, after what happened at the lighthouse."',
    `The room smells of salt and old paper. Maps cover the walls; one of them, marked in red ink, shows a route that no ship has taken in a hundred years. ${'The wind keeps at the shutters while the kettle sings. '.repeat(8)}`,
    '**What do you do?**',
].join('\n\n');


/** @param {import('@playwright/test').Page} page */
const list = page => greetingsList(page);
/** The articles drawn: the feed draws those near the view. @param {import('@playwright/test').Page} page */
const rows = page => swipeRows(page);
/** @param {import('@playwright/test').Page} page */
const place = page => list(page).locator('[data-kit=note]').first();
/**
 * @param {import('@playwright/test').Page} page
 * @param {number} n
 */
const article = (page, n) => list(page).getByRole('article', { name: new RegExp(`^#${n}(\\s|$)`) });
/** @param {import('@playwright/test').Page} page */
const selectByNumber = page => list(page).getByRole('spinbutton', { name: 'Select by number' });
/** The list's own Switch or Show in chat, before the articles. @param {import('@playwright/test').Page} page */
const goSelected = page => list(page).getByRole('button', { name: /^(Switch|Show in chat)$/ }).first();

test.describe('swipe list', () => {
    test.beforeEach(testSetup.awaitST);

    test('its box has the theme\'s panel color and border, though no kit page is around it', async ({ page }) => {
        const avatar = await createCharacter(page, 'Glass', ['First.', 'Second.']);
        await openCharacter(page, avatar);
        await useTheme(page, 'E2E glass', {
            'theme/blur_tint_color': 'rgba(20, 60, 100, 0.4)',
            'theme/border_color': 'rgba(200, 50, 150, 0.8)',
        });
        await page.locator('#chat .mes[mesid="0"] .swipes-counter').click();
        await expect(list(page)).toBeVisible();
        await expect(list(page)).toHaveCSS('background-color', 'rgba(20, 60, 100, 0.4)');
        await expect(list(page)).toHaveCSS('border', '1px solid rgba(200, 50, 150, 0.8)');
    });

    test('opens at the current swipe from the counter', async ({ page }) => {
        const avatar = await createCharacter(page, 'Alt', ['Hello *there*.', 'Second **bold**.', 'Third.']);
        await openCharacter(page, avatar);
        await swipeGo(page, 3);
        await expect.poll(async () => (await chatSwipe(page)).id).toBe(2);

        await page.locator('#chat .mes[mesid="0"] .swipes-counter').click();
        await expect(list(page)).toBeVisible();
        await expect(rows(page)).toHaveCount(3);
        await expect(place(page)).toHaveText('#3 of 3');
        await expect(rows(page).nth(2).locator('[data-kit=badge]')).toContainText(['Current']);
        await expect(rows(page).nth(0)).toHaveAccessibleName(/^#1\b/);
        await expect(rowText(rows(page).nth(0)).locator('em')).toHaveText('there');
        await expect(rowText(rows(page).nth(1)).locator('strong')).toHaveText('bold');
        await expect(rows(page).nth(0)).toContainText(/\d+ tokens/);

        await rows(page).nth(0).getByRole('button', { name: 'Switch' }).click();
        await expect(list(page)).toBeHidden();
        await expect.poll(async () => (await chatSwipe(page)).id).toBe(0);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toContainText('Hello there.');
    });

    test('selects a swipe by number, and Enter there switches to it', async ({ page }) => {
        const avatar = await createCharacter(page, 'AltSelect', Array.from({ length: 40 }, (_, i) => `Swipe ${i + 1}.`));
        await openCharacter(page, avatar);
        await swipeGo(page, 40);
        await expect.poll(async () => (await chatSwipe(page)).id).toBe(39);

        await page.locator('#chat .mes[mesid="0"] .swipes-counter').click();
        await expect(place(page)).toHaveText('#40 of 40');
        await expect(selectByNumber(page)).toHaveValue('40');
        await selectByNumber(page).fill('5');
        await selectByNumber(page).press('Tab');
        await expect(article(page, 5)).toBeInViewport();
        expect((await chatSwipe(page)).id).toBe(39);
        await goSelected(page).click();
        await expect(list(page)).toBeHidden();
        await expect.poll(async () => (await chatSwipe(page)).id).toBe(4);
        await expect.poll(() => page.evaluate(async () => (await import('/script.js')).isSwipingAllowed())).toBe(true);

        await page.locator('#chat .mes[mesid="0"] .swipes-counter').click();
        await expect(place(page)).toHaveText('#5 of 40');
        await selectByNumber(page).fill('12');
        await selectByNumber(page).press('Enter');
        await expect(list(page)).toBeHidden();
        await expect.poll(async () => (await chatSwipe(page)).id).toBe(11);
    });

    test('searches swipes on the server, showing only the matches, marked; Enter goes to the first', async ({ page }) => {
        const avatar = await createCharacter(page, 'AltSearch', Array.from({ length: 60 }, (_, n) =>
            `Alternative ${n}.${n === 30 ? ' A red Lighthouse.' : n % 10 === 0 && n > 0 ? ' A lighthouse.' : ''}`));
        await openCharacter(page, avatar);
        await swipeGo(page, 55);
        await expect.poll(async () => (await chatSwipe(page)).id).toBe(54);

        await page.locator('#chat .mes[mesid="0"] .swipes-counter').click();
        await expect(article(page, 55)).toBeInViewport();
        const search = list(page).getByRole('searchbox', { name: 'Search' });
        const found = list(page).locator('[data-kit=status]');
        await search.pressSequentially('lighth');
        await expect(found).toHaveText('5 matches');
        await expect(rows(page)).toHaveCount(5);
        await expect(list(page).locator('[data-part=mark]')).toHaveCount(5);
        await search.press('Enter');
        await expect(article(page, 11)).toBeInViewport();
        await expect(selectByNumber(page)).toHaveValue('11');
        await search.fill('red LIGHTHOUSE');
        await expect(found).toHaveText('1 match');
        await expect(rows(page)).toHaveCount(1);
        const marks = rowText(article(page, 31)).locator('.match');
        await expect(marks).toHaveText(['red', 'Lighthouse']);
        await expect(marks.first()).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        await selectByNumber(page).fill('40');
        await selectByNumber(page).press('Tab');
        await expect(search).toHaveValue('');
        await expect(article(page, 40)).toBeInViewport();
        await search.fill('no such words');
        await expect(found).toHaveText('Nothing matches.');
        await expect(rows(page)).toHaveCount(0);
        await search.fill('');
        await expect(found).toHaveCount(0);
        await expect(list(page).locator('.match')).toHaveCount(0);
    });

    test('keeps the current swipe in place while the list renders', async ({ page }) => {
        const avatar = await createCharacter(page, 'AltPlace', Array.from({ length: 60 }, (_, n) => n % 3 === 0 ? longGreeting(n) : `Short ${n}.`));
        await openCharacter(page, avatar);
        await swipeGo(page, 56);
        await expect.poll(async () => (await chatSwipe(page)).id).toBe(55);
        await page.evaluate(() => {
            /** @type {{ t: number, offset: number }[]} */
            const samples = [];
            // @ts-ignore
            window.placeSamples = samples;
            const t0 = performance.now();
            const sample = () => {
                const scroller = document.querySelector('[data-kit=dialog] [role=feed]');
                const row = [...(scroller?.querySelectorAll('[role=article]') ?? [])]
                    .find(each => [...each.querySelectorAll('[data-kit=badge]')].some(badge => badge.textContent === 'Current'));
                if (scroller && row?.querySelector('[data-kit=user-text] *')) {
                    samples.push({ t: performance.now() - t0, offset: row.getBoundingClientRect().top - scroller.getBoundingClientRect().top });
                }
                if (performance.now() - t0 < 3000) requestAnimationFrame(sample);
                // @ts-ignore
                else window.placeDone = true;
            };
            requestAnimationFrame(sample);
        });
        await page.locator('#chat .mes[mesid="0"] .swipes-counter').click();
        // @ts-ignore
        await expect.poll(() => page.evaluate(() => window.placeDone), { timeout: 10000 }).toBe(true);
        /** @type {{ t: number, offset: number }[]} */
        // @ts-ignore
        const samples = await page.evaluate(() => window.placeSamples);
        expect(samples.length).toBeGreaterThan(10);
        const settled = samples.at(-1)?.offset ?? 0;
        expect(samples.filter(x => Math.abs(x.offset - settled) > 0.5).length).toBeLessThanOrEqual(2);
    });

    test('edits, reorders, sets the default and removes greetings', async ({ page }) => {
        const g = ['Zero', 'One', 'Two', 'Three'];
        const avatar = await createCharacter(page, 'AltGreet', g);
        await openCharactersPage(page);
        await openCharacter(page, avatar);
        await openInfoTab(page, 'greeting');
        await page.locator('.open_alternate_greetings').click();
        await expect(rows(page)).toHaveCount(4);
        await expect(page.getByRole('dialog', { name: 'Greetings' })).toBeVisible();

        await listEdit(page, 1, 'One *edited*');
        await rows(page).nth(1).getByRole('button', { name: 'Done' }).click();
        await expect(rowText(rows(page).nth(1)).locator('em')).toHaveText('edited');
        expect((await storedModel(page, avatar)).greetings).toEqual([g[0], 'One *edited*', g[2], g[3]]);
        await expect.poll(async () => (await pageModel(page, avatar)).greetings[1]).toBe('One *edited*');

        // A click on a word edits there.
        await rowText(rows(page).nth(2)).getByText('Two').click({ position: { x: 1, y: 5 } });
        await expect(rowEditor(rows(page).nth(2))).toBeFocused();
        await page.keyboard.type('Just ');
        await expect.poll(async () => (await storedModel(page, avatar)).greetings[2]).toBe('Just Two');
        await rows(page).nth(2).getByRole('button', { name: 'Done' }).click();
        g[2] = 'Just Two';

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
        await expect(rowText(rows(page).nth(0))).toContainText('Three');
        await expect.poll(async () => (await storedModel(page, avatar)).greetings).toEqual([g[3], g[0], 'One *edited*', g[2]]);
        await rowAction(rows(page).nth(0), 'Move down');
        await expect(rowText(rows(page).nth(1))).toContainText('Three');

        await listToggleDefault(page, 3);
        await expect.poll(async () => (await storedModel(page, avatar)).defaultIndex).toBe(3);
        await expect(rows(page).nth(3).locator('[data-kit=badge]')).toContainText(['Default']);

        const emptied = rows(page).nth(2);
        await rowAction(emptied, 'Edit');
        await rowEditor(emptied).fill('');
        await expect(heldWarning(emptied)).toHaveText(/a greeting can’t be empty/);
        await listDelete(page, 2);
        await expect(rows(page)).toHaveCount(3);
        const stored = await storedModel(page, avatar);
        expect(stored.greetings).toHaveLength(3);
        await expect.poll(() => pageModel(page, avatar)).toEqual(stored);
        await expect(page.locator('.greeting-pager-total')).toHaveText('/3');

        expect(await listAdd(page, 'Four')).toMatchObject({ stored: 'Four' });
        await expect(rows(page)).toHaveCount(4);
        expect((await storedModel(page, avatar)).greetings[3]).toBe('Four');
    });

    test('adds greetings as drafts below the list', async ({ page }) => {
        const one = await createCharacter(page, 'AltOne', ['Only']);
        const avatar = await createCharacter(page, 'AltBox', Array.from({ length: 12 }, (_, i) => longGreeting(i)));
        await openCharactersPage(page);
        await openCharacter(page, one);
        await openInfoTab(page, 'greeting');
        await page.locator('.open_alternate_greetings').click();
        await expect(rows(page)).toHaveCount(1);
        await expect(place(page)).toHaveText('#1 of 1');
        await listToggleDefault(page, 0);
        await expect(place(page)).toHaveText('1 greeting');
        await page.keyboard.press('Escape');
        await expect(list(page)).toBeHidden();

        await openCharacter(page, avatar);
        await openInfoTab(page, 'greeting');
        await page.locator('.open_alternate_greetings').click();
        await expect(place(page)).toHaveText('#1 of 12');
        await listToggleDefault(page, 0);
        await expect(place(page)).toHaveText('12 greetings');

        await listAdd(page, 'Ctrl');
        await expect(place(page)).toHaveText('13 greetings');
        await listAdd(page, 'Button');
        await expect(place(page)).toHaveText('14 greetings');
        await expect.poll(async () => (await storedModel(page, avatar)).greetings.slice(12)).toEqual(['Ctrl', 'Button']);
        await expect(page.locator('dialog.popup')).toHaveCount(0);

        await list(page).getByRole('button', { name: 'New greeting' }).click();
        await list(page).getByRole('button', { name: 'Discard' }).click();
        await expect(list(page).getByRole('button', { name: 'New greeting' })).toBeVisible();
        expect((await storedModel(page, avatar)).greetings).toHaveLength(14);
    });

    test('sizes the new greeting from one line up to 30% of the screen', async ({ page }) => {
        const between = await betweenConnection(page);
        await page.reload();
        await testSetup.awaitST({ page });
        const avatar = await createCharacter(page, 'AltGrow', ['Zero']);
        await openCharactersPage(page);
        await openCharacter(page, avatar);
        await openInfoTab(page, 'greeting');
        await page.locator('.open_alternate_greetings').click();
        await list(page).getByRole('button', { name: 'New greeting' }).click();
        const drafted = list(page).locator('[data-kit=user-text-editor]').last();
        const box = drafted.locator('[data-part=editor]');
        await expect(drafted.locator('.cm-line')).toHaveCount(1);
        const line = await drafted.locator('.cm-line').evaluate(el => el.getBoundingClientRect().height);
        expect((await box.boundingBox())?.height).toBeLessThan(line * 2.5);
        // The draft becomes the added greeting's article once the add answers, so the add waits for the measuring.
        /** @type {() => void} */
        let release = () => {};
        const measured = new Promise(resolve => release = () => resolve(undefined));
        between.onAction = action => (action.type === 'swipes.add' ? measured.then(() => {}) : undefined);
        await drafted.locator('.cm-content').fill(Array.from({ length: 80 }, (_, i) => `Line ${i}`).join('\n'));
        const screen = await page.evaluate(() => window.innerHeight);
        await expect.poll(async () => (await box.boundingBox())?.height).toBeGreaterThan(line * 5);
        expect((await box.boundingBox())?.height).toBeLessThanOrEqual(screen * 0.3 + 1);
        release();
        await expect.poll(async () => (await storedModel(page, avatar)).greetings).toHaveLength(2);
    });

    test('keeps the typed text when the server refuses a write', async ({ page }) => {
        const between = await betweenConnection(page);
        await page.reload();
        await testSetup.awaitST({ page });
        const avatar = await createCharacter(page, 'AltRefused', ['Zero', 'One']);
        await openCharactersPage(page);
        await openCharacter(page, avatar);
        await openInfoTab(page, 'greeting');
        await page.locator('.open_alternate_greetings').click();
        await expect(rows(page)).toHaveCount(2);
        between.onAction = action => (action.type === 'swipes.write' ? { ...action, payload: { ...action.payload, avatar: 'nobody.png' } } : undefined);
        const row = rows(page).nth(1);
        await rowAction(row, 'Edit');
        await rowEditor(row).fill('One typed');
        await expect(row).toContainText('Not saved');
        await expect(rowEditor(row)).toHaveText('One typed');
        expect((await storedModel(page, avatar)).greetings).toEqual(['Zero', 'One']);
    });

    test('applies concurrent writes to one card in order', async ({ page }) => {
        const g = Array.from({ length: 6 }, (_, i) => `G${i}`);
        const avatar = await createCharacter(page, 'AltQueue', g);
        await openCharacter(page, avatar);
        await page.locator('#chat .mes[mesid="0"] .swipes-counter').click();
        await expect(rows(page)).toHaveCount(6);
        const writes = await page.evaluate(async ({ g, avatar }) => {
            // @ts-ignore
            const headers = { ...stTest.context().getRequestHeaders(), 'Content-Type': 'application/json' };
            const send = (/** @type {object} */ payload) => fetch('/api/ui/swipes.write', { method: 'POST', headers, body: JSON.stringify(payload) })
                .then(r => r.text())
                .then(text => JSON.parse(text.split('\n')[0]));
            const card = await (await fetch('/api/characters/get', { method: 'POST', headers, body: JSON.stringify({ avatar_url: avatar }) })).json();
            const { ids } = card.card_greetings;
            return Promise.all(g.map((text, k) => send({
                avatar,
                id: ids[k],
                text: `${text} edited`,
                changes: [{ from: text.length, to: text.length, insert: ' edited', deleted: '' }],
                change: `e2e/${k}`,
            })));
        }, { g, avatar });
        expect(writes.map(a => a.ok)).toEqual(g.map(() => true));
        expect((await storedModel(page, avatar)).greetings).toEqual(g.map(text => `${text} edited`));
    });

    test('offers the card actions on greetings from the first message', async ({ page }) => {
        const g = ['Zero', 'One', 'Two'];
        const avatar = await createCharacter(page, 'SwipesGreetingCard', g);
        await openCharacter(page, avatar);
        await page.locator('#chat .mes[mesid="0"] .swipes-counter').click();
        await expect(rows(page)).toHaveCount(3);
        await expect(rows(page).nth(1).locator('[data-part=drag]')).toHaveCount(1);
        await rows(page).nth(1).getByRole('button', { name: 'Actions' }).click();
        await expect(page.getByRole('menuitem')).toContainText(['Copy', 'Default greeting', 'Edit', 'Delete from card']);
        await page.getByRole('menuitem', { name: 'Copy' }).click();
        await expect(list(page).getByRole('button', { name: 'New greeting' })).toBeVisible();
        const notIcons = await list(page).evaluate(dialog => [...dialog.querySelectorAll('[class*="fa-"]')]
            .filter(el => !getComputedStyle(el, '::before').fontFamily.includes('Font Awesome'))
            .map(el => el.className));
        expect(notIcons).toEqual([]);

        await listEdit(page, 1, 'One edited');
        await expect.poll(async () => (await storedModel(page, avatar)).greetings).toEqual([g[0], 'One edited', g[2]]);
        await rows(page).nth(1).getByRole('button', { name: 'Done' }).click();
        await expect(rowText(rows(page))).toContainText([g[0], 'One edited', g[2]]);

        await listToggleDefault(page, 2);
        await expect.poll(async () => (await storedModel(page, avatar)).defaultIndex).toBe(2);

        await listMoveToEnd(page, 0);
        await expect.poll(async () => (await storedModel(page, avatar)).greetings).toEqual(['One edited', g[2], g[0]]);

        await listAdd(page, 'Three');
        await expect.poll(async () => (await storedModel(page, avatar)).greetings).toHaveLength(4);

        await listDelete(page, 3);
        await expect.poll(async () => (await storedModel(page, avatar)).greetings).toEqual(['One edited', g[2], g[0]]);
        await expect.poll(async () => (await pageModel(page, avatar)).greetings).toEqual(['One edited', g[2], g[0]]);
    });

    test('addSwipe on an unstored greeting stores the first message and keeps the greetings card-linked', async ({ page }) => {
        const g = ['Zero', 'One'];
        const avatar = await createCharacter(page, 'AltAddSwipe', g);
        await openCharacter(page, avatar);
        const added = 'Added';
        await page.evaluate(async (text) => {
            // @ts-ignore
            await stTest.context().addSwipe(0, text);
        }, added);
        const firstMessageSwipes = () => page.evaluate(async (avatar) => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const response = await fetch('/api/chats/first-message/swipes', { method: 'POST', headers, body: JSON.stringify({ avatar_url: avatar, offset: 0, limit: 100 }) });
            const swipesPage = await response.json();
            return { stored: swipesPage.stored, texts: swipesPage.swipes.map((/** @type {any} */ a) => a.mes) };
        }, avatar);
        await expect.poll(firstMessageSwipes).toEqual({ stored: 1, texts: [added, g[0], g[1]] });

        await page.reload();
        await testSetup.awaitST({ page });
        await openCharacter(page, avatar);
        await expect.poll(() => page.evaluate(() => {
            // @ts-ignore
            return stTest.context().siblingsOf(stTest.context().chat[0]).count;
        })).toBe(3);

        const status = await page.evaluate(async ({ avatar, old, text, hash }) => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const card = await (await fetch('/api/characters/get', { method: 'POST', headers, body: JSON.stringify({ avatar_url: avatar }) })).json();
            const id = card.card_greetings.ids[card.card_greetings.texts.indexOf(old)];
            const response = await fetch('/api/characters/greetings/edit', { method: 'POST', headers, body: JSON.stringify({ avatar_url: avatar, greeting_id: id, expected_hash: hash, text }) });
            return response.status;
        }, { avatar, old: g[0], text: 'Zero edited', hash: hashGreetingText(g[0]) });
        expect(status).toBe(200);
        expect(await firstMessageSwipes()).toEqual({ stored: 1, texts: [added, 'Zero edited', g[1]] });
    });


    test('Show in chat shows a greeting in its character\'s chat, and says why not in another character\'s chat', async ({ page }) => {
        const g = ['Morning.', 'Evening.', 'Night.'];
        const avatar = await createCharacter(page, 'AltShow', g);
        await openCharactersPage(page);
        await openCharacter(page, avatar);
        await openInfoTab(page, 'greeting');
        await page.locator('.open_alternate_greetings').click();
        await expect(rows(page)).toHaveCount(3);
        await rows(page).nth(2).getByRole('button', { name: 'Show in chat' }).click();
        await expect(list(page)).toBeHidden();
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toContainText('Night.');

        const other = await createCharacter(page, 'AltOther', ['Other.']);
        await openCharacter(page, other);
        await page.evaluate(async (avatar) => {
            const { newUi } = await import('/scripts/new-ui-page.js');
            newUi().swipes.openGreetings(avatar, 'x');
        }, avatar);
        await expect(rows(page)).toHaveCount(3);
        await rows(page).nth(1).getByRole('button', { name: 'Show in chat' }).click();
        await expect(rows(page).nth(1)).toContainText('Open a chat with this character first.');
        await expect(list(page)).toBeVisible();
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toContainText('Other.');
    });

    test('shows the st-swipes IndexedDB list after a reload before swipes.open answers', async ({ page }) => {
        const avatar = await createCharacter(page, 'AltKept', ['A.', 'B.']);
        await openCharacter(page, avatar);
        await page.locator('#chat .mes[mesid="0"] .swipes-counter').click();
        await expect(rows(page)).toHaveCount(2);
        await page.keyboard.press('Escape');
        await expect.poll(() => page.evaluate(() => new Promise((resolve) => {
            const request = indexedDB.open('st-swipes');
            request.onsuccess = () => {
                const all = request.result.transaction('seen').objectStore('seen').getAll();
                all.onsuccess = () => resolve(all.result.length);
            };
        }))).toBeGreaterThan(0);

        const between = await betweenConnection(page);
        await page.reload();
        await testSetup.awaitST({ page });
        await openCharacter(page, avatar);
        /** @type {() => void} */
        let release = () => {};
        const held = new Promise(resolve => { release = () => resolve(undefined); });
        between.onAction = action => (action.type === 'swipes.open' ? held.then(() => {}) : undefined);
        await page.locator('#chat .mes[mesid="0"] .swipes-counter').click();
        await expect(rows(page)).toHaveCount(2);
        await expect(rowText(rows(page).nth(1))).toContainText('B.');
        release();
    });

    test('opens when indexedDB.open throws', async ({ page }) => {
        await page.addInitScript(() => {
            // @ts-ignore
            indexedDB.open = () => { throw new Error('blocked'); };
        });
        await page.reload();
        await testSetup.awaitST({ page });
        const avatar = await createCharacter(page, 'AltNoDb', ['A.', 'B.']);
        await openCharacter(page, avatar);
        await page.locator('#chat .mes[mesid="0"] .swipes-counter').click();
        await expect(rows(page)).toHaveCount(2);
        await page.keyboard.press('Escape');
        await page.locator('#chat .mes[mesid="0"] .swipes-counter').click();
        await expect(rows(page)).toHaveCount(2);
    });

    test('shows the last loaded list on reopen before swipes.open answers', async ({ page }) => {
        const between = await betweenConnection(page);
        await page.reload();
        await testSetup.awaitST({ page });
        const avatar = await createCharacter(page, 'AltCache', ['A.', 'B.']);
        await openCharacter(page, avatar);
        await page.locator('#chat .mes[mesid="0"] .swipes-counter').click();
        await expect(rows(page)).toHaveCount(2);
        await page.keyboard.press('Escape');
        await expect(list(page)).toBeHidden();
        /** @type {() => void} */
        let release = () => {};
        const held = new Promise(resolve => { release = () => resolve(undefined); });
        between.onAction = action => (action.type === 'swipes.open' ? held.then(() => {}) : undefined);
        await page.locator('#chat .mes[mesid="0"] .swipes-counter').click();
        await expect(rows(page)).toHaveCount(2);
        await expect(rowText(rows(page).nth(1))).toContainText('B.');
        release();
    });
});

test.describe('swipe list on a phone', () => {
    const { viewport, deviceScaleFactor, isMobile, hasTouch, userAgent } = devices['Pixel 7'];
    test.use({ viewport, deviceScaleFactor, isMobile, hasTouch, userAgent });
    test.beforeEach(testSetup.awaitST);

    test('opens on tap with finger-sized controls', async ({ page }) => {
        const avatar = await createCharacter(page, 'AltTap', ['First.', 'Second.']);
        await page.evaluate(async (avatar) => {
            // @ts-ignore
            await stTest.context().getCharacters();
            // @ts-ignore
            await stTest.context().openCharacterChat(avatar);
        }, avatar);
        await expect(page.locator('#chat .mes[mesid="0"]')).toContainText('First.', { timeout: 15000 });
        const editor = page.locator('#charInfoHolder > .drawer-toggle .drawer-icon');
        if (await page.locator('div#delete_button').isVisible()) await editor.tap();
        await expect(page.locator('div#delete_button')).toBeHidden();
        const counter = page.locator('#chat .mes[mesid="0"] .swipes-counter');
        await expect(counter).toHaveClass(/swipe-picker-enabled/);
        await counter.tap();
        await expect(list(page)).toBeVisible();
        await expect(rows(page)).toHaveCount(2);
        const dialog = /** @type {{ x: number, width: number }} */ (await list(page).boundingBox());
        expect(dialog.x).toBeGreaterThanOrEqual(0);
        expect(dialog.x + dialog.width).toBeLessThanOrEqual(viewport.width);
        const go = await rows(page).nth(0).getByRole('button', { name: 'Switch' }).boundingBox();
        expect(go?.height).toBeGreaterThanOrEqual(44);
        await rows(page).nth(1).getByRole('button', { name: 'Switch' }).tap();
        await expect(list(page)).toBeHidden();
        await expect.poll(async () => (await chatSwipe(page)).id).toBe(1);
    });

    /**
     * @param {import('@playwright/test').Page} page
     * @param {number} count
     */
    async function timeOpen(page, count) {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        try {
            return await page.evaluate(async (count) => {
                const start = performance.now();
                /** @type {HTMLElement} */ (document.querySelector('#chat .mes[mesid="0"] .swipes-counter')).click();
                /** @type {{ current: number, rowsThen: number, all: number }} */
                const times = { current: 0, rowsThen: 0, all: 0 };
                // The list is whole once it counts all its rows; the feed draws only those near the view.
                const whole = new RegExp(`of ${count.toLocaleString('en-US')}$`);
                await new Promise((resolve) => {
                    const check = () => {
                        const dialog = document.querySelector('[data-kit=dialog]');
                        const rows = dialog?.querySelectorAll('[role=article]') ?? [];
                        const current = [...rows].find(row => [...row.querySelectorAll('[data-kit=badge]')].some(badge => badge.textContent === 'Current'));
                        if (!times.current && current?.querySelector('[data-kit=user-text] *')) {
                            times.current = performance.now() - start;
                            times.rowsThen = rows.length;
                        }
                        if (times.current && whole.test(dialog?.querySelector('[data-kit=note]')?.textContent ?? '')) {
                            requestAnimationFrame(() => requestAnimationFrame(() => {
                                times.all = performance.now() - start;
                                resolve(undefined);
                            }));
                        } else {
                            requestAnimationFrame(check);
                        }
                    };
                    check();
                });
                return times;
            }, count);
        } finally {
            await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
        }
    }

    /**
     * @param {import('@playwright/test').Page} page
     * @param {string} query
     * @param {number} matching
     */
    async function timeSearch(page, query, matching) {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        try {
            return await page.evaluate(async ({ query, matching }) => {
                const input = /** @type {HTMLInputElement} */ (document.querySelector('[data-kit=dialog] input[type=search]'));
                const start = performance.now();
                input.value = query;
                input.dispatchEvent(new Event('input', { bubbles: true }));
                /** @type {{ first: number, done: number, sawSearching: boolean }} */
                const times = { first: 0, done: 0, sawSearching: false };
                await new Promise((resolve) => {
                    const check = () => {
                        const status = document.querySelector('[data-kit=dialog] [data-kit=status]')?.textContent ?? '';
                        const found = Number(/(\d+) (found|match)/.exec(status)?.[1] ?? 0);
                        if (status.startsWith('Searching')) times.sawSearching = true;
                        if (!times.first && found > 0 && found <= matching) times.first = performance.now() - start;
                        if (found === matching && !status.startsWith('Searching')) {
                            times.done = performance.now() - start;
                            resolve(undefined);
                        } else {
                            requestAnimationFrame(check);
                        }
                    };
                    check();
                });
                return times;
            }, { query, matching });
        } finally {
            await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
        }
    }

    const CURRENT_MS = 1000;
    const OPEN_1000_MS = 3000;
    const OPEN_3000_MS = 8000;
    const SEARCH_MS = 1000;
    const SEARCH_3000_MS = 3000;

    test('opens and searches 1,000 long greetings within budget', async ({ page }) => {
        test.setTimeout(240000);
        const greetings = Array.from({ length: 1000 }, (_, i) => longGreeting(i) + (i === 700 ? ' A beacon.' : ''));
        const avatar = await createCharacter(page, 'AltBudget', greetings);
        const [lists] = await viewsFromReload(page, 'swipes.list');
        await openCharacter(page, avatar, { switchMenu: false });
        await expect(page.locator('#chat .mes[mesid="0"] .swipes-counter')).toContainText('/1000', { timeout: 30000 });
        const opened = lists.length;
        const open = await timeOpen(page, 1000);
        await expect.poll(() => lists.at(-1).items.length).toBe(1000);
        const parts = lastRead(lists.slice(opened).filter(list => list?.items?.length > 0), list => list.items.length);
        const first = parts[0];
        expect(first.complete).toBe(false);
        expect(first.items.length).toBeLessThan(1000);
        expect(first.items.map((/** @type {any} */ i) => i.index)).toContain(first.current);
        expect(parts.length).toBeGreaterThan(1);
        expect(parts.at(-1).items).toHaveLength(1000);
        const search = await timeSearch(page, 'beacon', 1);
        console.log(`[budget] 1000 greetings: current drawn ${Math.round(open.current)} ms (with ${open.rowsThen} rows), all ${Math.round(open.all)} ms, search first ${Math.round(search.first)} ms, done ${Math.round(search.done)} ms (CPU 4x)`);
        expect(open.current).toBeLessThan(CURRENT_MS);
        expect(open.all).toBeLessThan(OPEN_1000_MS);
        expect(search.done).toBeLessThan(SEARCH_MS);
    });

    test('opens 3,000 swipes within budget', async ({ page }) => {
        test.setTimeout(300000);
        const greetings = Array.from({ length: 1000 }, (_, i) => longGreeting(i));
        const avatar = await createCharacter(page, 'AltBudget3k', greetings);
        const [matches, lists] = await viewsFromReload(page, 'swipes.matches', 'swipes.list');
        const opened = await page.evaluate(async (avatar) => {
            // @ts-ignore
            const context = stTest.context();
            const swipes = Array.from({ length: 2000 }, (_, i) => `Stored opening ${i}. *It was a quiet night.* "Hello," says the keeper. ${'The tide comes in slowly, wave over wave. '.repeat(20)}`);
            const header = { user_name: 'User', character_name: 'Keeper', chat_metadata: {} };
            const first = { name: 'Keeper', is_user: false, send_date: Date.now(), mes: swipes[0], swipes, swipe_id: 0, swipe_info: swipes.map(() => ({ send_date: Date.now(), extra: {} })) };
            const file = new File([`${JSON.stringify(header)}\n${JSON.stringify(first)}`], 'opening.jsonl');
            const form = new FormData();
            form.set('avatar', file);
            form.set('file_type', 'jsonl');
            form.set('avatar_url', avatar);
            form.set('character_name', 'Keeper');
            form.set('user_name', 'User');
            const response = await fetch('/api/chats/import', { method: 'POST', headers: context.getRequestHeaders({ omitContentType: true }), body: form });
            return response.json();
        }, avatar);
        expect(opened.node_ids).toHaveLength(1);
        await openCharacter(page, avatar, { switchMenu: false });
        await page.evaluate(async ({ avatar, end }) => {
            const { openChatAt } = await import('/script.js');
            await openChatAt({ avatar_url: avatar }, end);
        }, { avatar, end: opened.node_ids[0] });
        await expect(page.locator('#chat .mes[mesid="0"] .swipes-counter')).toContainText('/3000', { timeout: 60000 });
        const open = await timeOpen(page, 3000);
        await page.keyboard.press('Escape');
        await expect(list(page)).toBeHidden();
        const reopen = await timeOpen(page, 3000);
        await expect.poll(() => lists.at(-1).complete && lists.at(-1).items.length, { timeout: 15000 }).toBe(3000);
        const searched = matches.length;
        const search = await timeSearch(page, 'Stored opening 1999', 1);
        const steps = lastRead(matches.slice(searched).filter(v => typeof v?.checked === 'number'), v => v.checked);
        const checked = steps.map((/** @type {any} */ v) => v.checked);
        expect(checked.length).toBeGreaterThan(1);
        expect(checked.at(-1)).toBe(3000);
        console.log(`[budget] 3000 alternatives: search first ${Math.round(search.first)} ms, done ${Math.round(search.done)} ms, in ${steps.length} parts, said it was searching while drawn: ${search.sawSearching} (CPU 4x)`);
        expect(search.done).toBeLessThan(SEARCH_3000_MS);
        console.log(`[budget] 3000 alternatives: current drawn ${Math.round(open.current)} ms (with ${open.rowsThen} rows), all ${Math.round(open.all)} ms; open again: current ${Math.round(reopen.current)} ms, all ${Math.round(reopen.all)} ms (CPU 4x)`);
        expect(open.rowsThen).toBeLessThan(3000);
        expect(open.current).toBeLessThan(CURRENT_MS);
        expect(open.all).toBeLessThan(OPEN_3000_MS);
        expect(reopen.current).toBeLessThan(CURRENT_MS);
        expect(reopen.all).toBeLessThan(OPEN_3000_MS);
    });
});
