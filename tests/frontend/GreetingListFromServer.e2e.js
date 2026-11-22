import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer, openInfoTab } from './frontent-test-utils.js';
import { bodyOf, waitForGreetingResponse, greetingRow, greetingsList, listDelete, listEdit, listToggleDefault, openGreetingsList } from './swipes-list.js';
import { cardToGreetingsModel } from '../../src/greeting-list.js';
import { hashGreetingText } from '../../src/greeting-ops.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {string[]} greetings
 * @returns {Promise<string>}
 */
async function createCharacter(page, name, greetings, defaultAt = 0) {
    return page.evaluate(async ({ name, greetings, defaultAt }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders({ omitContentType: true });
        const form = new FormData();
        form.set('ch_name', name);
        form.set('first_mes', greetings[defaultAt]);
        for (const text of greetings.filter((_, i) => i !== defaultAt)) form.append('alternate_greetings', text);
        form.set('extensions', JSON.stringify({ greeting_default_position: defaultAt }));
        const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return response.text();
    }, { name, greetings, defaultAt });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function openCharacter(page, avatar) {
    await openCharacterManagementDrawer(page);
    await page.evaluate(async (avatar) => {
        // @ts-ignore
        await stTest.context().getCharacters();
        const { selectCharacterByAvatar } = await import('/script.js');
        await selectCharacterByAvatar(avatar);
    }, avatar);
    await expect(page.locator('#avatar_url_pole')).toHaveValue(avatar, { timeout: 10000 });
    await expect.poll(() => page.evaluate(() => {
        // @ts-ignore
        return typeof stTest.context().chat[0]?.node_id;
    }), { timeout: 10000 }).toBe('string');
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
        if (!response.ok) throw new Error(`get failed: ${response.status}`);
        return response.json();
    }, avatar);
    return cardToGreetingsModel(card);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function pageModel(page, avatar) {
    const card = await page.evaluate((avatar) => {
        // @ts-ignore
        return JSON.parse(JSON.stringify(stTest.context().getCharacterByAvatar(avatar)));
    }, avatar);
    return cardToGreetingsModel(card);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} op
 * @param {{ avatar_url: string, position: number, [key: string]: unknown }} body an edit or a delete names the greeting
 *   stored at `position` now, sent by its id
 */
async function otherSessionOp(page, op, body) {
    const status = await page.evaluate(async ({ op, body }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const card = await (await fetch('/api/characters/get', { method: 'POST', headers, body: JSON.stringify({ avatar_url: body.avatar_url }) })).json();
        const { position, ...rest } = body;
        const sent = { ...rest, greeting_id: card.card_greetings.ids[position] };
        const response = await fetch(`/api/characters/greetings/${op}`, { method: 'POST', headers, body: JSON.stringify(sent) });
        return response.status;
    }, { op, body });
    expect(status).toBe(200);
}

/**
 * @param {import('@playwright/test').Browser} browser
 * @param {(other: import('@playwright/test').Page) => Promise<T>} fn
 * @template T
 */
async function withOtherSession(browser, fn) {
    const context = await browser.newContext();
    try {
        const other = await context.newPage();
        await testSetup.awaitST({ page: other });
        return await fn(other);
    } finally {
        await context.close();
    }
}

const stamp = () => `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

test.describe('greeting list after a save', () => {
    test.beforeEach(testSetup.awaitST);

    /**
     * @param {import('@playwright/test').Page} page
     * @param {string} name
     * @param {boolean} popup
     */
    async function afterRemoteDelete(page, name, popup) {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`, `Three ${s}`];
        const avatar = await createCharacter(page, `${name}-${s}`, g);
        await openCharacter(page, avatar);
        if (popup) await openGreetingsList(page, 4);
        await otherSessionOp(page, 'delete', { avatar_url: avatar, position: 3, expected_hash: hashGreetingText(g[3]) });
        return { s, g, avatar };
    }

    /**
     * @param {import('@playwright/test').Page} page
     * @param {string} avatar
     */
    async function expectPageMatchesServerList(page, avatar) {
        const stored = await storedModel(page, avatar);
        expect(await pageModel(page, avatar)).toEqual(stored);
        await expect(page.locator('.greeting-pager-total')).toHaveText(`/${stored.greetings.length}`);
    }

    test('sends a compact delta for a 1000-greeting edit without fetching the card', async ({ page }) => {
        const suffix = stamp();
        const greetings = Array.from({ length: 1000 }, (_, i) => `Greeting ${i} ${suffix}`);
        const avatar = await createCharacter(page, `Compact-${suffix}`, greetings);
        await openCharacter(page, avatar);
        const fullCharacterRequests = [];
        const record = request => fullCharacterRequests.push(request.url());
        page.on('request', record);
        const edited = page.waitForResponse(response => response.url().endsWith('/api/characters/greetings/edit'));
        const synced = page.waitForResponse(response => response.url().endsWith('/api/characters/changes'), { timeout: 15000 });
        const text = `Changed ${suffix}`;
        expect(await page.evaluate(async text => (await import('/script.js')).saveGreetingField(text, { confirmed: true }), text)).toBe(true);
        const response = await edited;
        const payload = await response.json();
        expect(payload.edit).toMatchObject({ text });
        expect(payload.greetings).toBeUndefined();
        expect(payload.ids).toBeUndefined();
        expect(payload.hashes).toBeUndefined();
        expect(payload.card_token_counts).toBeUndefined();
        expect(JSON.stringify(payload).length).toBeLessThan(2000);
        await synced;
        page.off('request', record);
        expect(fullCharacterRequests.filter(url => /\/api\/characters\/(get|batch)$/.test(new URL(url).pathname))).toEqual([]);
        await expect(page.locator('.greeting-pager-total')).toHaveText('/1000');
        await expectPageMatchesServerList(page, avatar);
    });

    test('resolves macros in the edited current greeting', async ({ page }) => {
        const name = `GreetingMacros-${stamp()}`;
        const avatar = await createCharacter(page, name, ['Hello']);
        await openCharacter(page, avatar);
        const text = 'Hi {{user}}, I am {{char}}.';
        expect(await page.evaluate(async text => (await import('/script.js')).saveGreetingField(text, { confirmed: true }), text)).toBe(true);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toContainText(name);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).not.toContainText('{{');
    });

    test('shows another session\'s delete after a sidebar pager edit', async ({ page }) => {
        const { s, g, avatar } = await afterRemoteDelete(page, 'ServerListPager', false);
        const saved = await page.evaluate(async (text) => {
            const { saveGreetingField } = await import('/script.js');
            return saveGreetingField(text);
        }, `Zero edited ${s}`);
        expect(saved).toBe(true);
        expect(await storedModel(page, avatar)).toEqual({ greetings: [`Zero edited ${s}`, g[1], g[2]], defaultIndex: 0 });
        await expectPageMatchesServerList(page, avatar);
    });

    test('shows another session\'s delete after a list row edit', async ({ page }) => {
        const { s, g, avatar } = await afterRemoteDelete(page, 'ServerListRowEdit', true);
        await listEdit(page, g[1], `One edited ${s}`);
        expect(await storedModel(page, avatar)).toEqual({ greetings: [g[0], `One edited ${s}`, g[2]], defaultIndex: 0 });
        await expectPageMatchesServerList(page, avatar);
    });

    test('shows another session\'s delete after setting the default from the list', async ({ page }) => {
        const { g, avatar } = await afterRemoteDelete(page, 'ServerListSetDefault', true);
        await listToggleDefault(page, g[1]);
        expect(await storedModel(page, avatar)).toEqual({ greetings: [g[0], g[1], g[2]], defaultIndex: 1 });
        await expectPageMatchesServerList(page, avatar);
        await expect(greetingsList(page).locator('li.swipe')).toHaveCount(3, { timeout: 10000 });
    });

    test('shows another session\'s delete after a list demote', async ({ page }) => {
        const { g, avatar } = await afterRemoteDelete(page, 'ServerListDemote', true);
        await listToggleDefault(page, g[0]);
        expect(await storedModel(page, avatar)).toEqual({ greetings: [g[0], g[1], g[2]], defaultIndex: null });
        await expectPageMatchesServerList(page, avatar);
    });

    test('shows another session\'s delete after a list move', async ({ page }) => {
        const { g, avatar } = await afterRemoteDelete(page, 'ServerListMove', true);
        const greetingResponse = page.waitForResponse(r => r.request().postDataJSON()?.type === 'swipes.greeting');
        await greetingRow(page, g[2]).locator('.swipe-drag').press('Home');
        expect((await bodyOf(await greetingResponse)).ok).toBe(true);
        expect(await storedModel(page, avatar)).toEqual({ greetings: [g[2], g[0], g[1]], defaultIndex: 1 });
        await expectPageMatchesServerList(page, avatar);
        await expect(greetingsList(page).locator('li.swipe')).toHaveCount(3, { timeout: 10000 });
    });

    test('shows another session\'s delete after a list delete', async ({ page }) => {
        const { g, avatar } = await afterRemoteDelete(page, 'ServerListDelete', true);
        await listDelete(page, g[1]);
        expect(await storedModel(page, avatar)).toEqual({ greetings: [g[0], g[2]], defaultIndex: 0 });
        await expectPageMatchesServerList(page, avatar);
        await expect(greetingsList(page).locator('li.swipe')).toHaveCount(2, { timeout: 10000 });
    });

    test('updates the chat to a pager edit of the current greeting despite a concurrent delete', async ({ page }) => {
        const { s, g, avatar } = await afterRemoteDelete(page, 'ServerListFollow', false);
        await page.evaluate(async () => {
            const { swipe } = await import('/script.js');
            const { SWIPE_DIRECTION, SWIPE_SOURCE } = await import('/scripts/constants.js');
            await swipe(null, SWIPE_DIRECTION.RIGHT, { source: SWIPE_SOURCE.SWIPE_PICKER, forceMesId: 0, forceSwipeId: 1 });
        });
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(g[1], { timeout: 10000 });
        await openInfoTab(page, 'greeting');
        await page.locator('.greeting-pager-next').click();
        await expect(page.locator('.greeting-pager-input')).toHaveValue('2');

        const edited = `One edited ${s}`;
        const saved = await page.evaluate(async (text) => {
            const { saveGreetingField } = await import('/script.js');
            return saveGreetingField(text);
        }, edited);
        expect(saved).toBe(true);
        expect((await storedModel(page, avatar)).greetings).toEqual([g[0], edited, g[2]]);
        await expectPageMatchesServerList(page, avatar);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(edited, { timeout: 10000 });
        const firstMessage = await page.evaluate(() => {
            // @ts-ignore
            const m = stTest.context().chat[0];
            return { mes: m.mes, swipe_id: m.swipe_id };
        });
        expect(firstMessage).toEqual({ mes: edited, swipe_id: 1 });
    });

    /**
     * @param {import('@playwright/test').Page} page
     * @param {string} name
     */
    async function withDefaultAtOne(page, name) {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`];
        const avatar = await createCharacter(page, `${name}-${s}`, g, 1);
        await openCharacter(page, avatar);
        return { s, g, avatar };
    }

    test('clears the default on demote despite another session deleting an earlier greeting', async ({ page }) => {
        const { g, avatar } = await withDefaultAtOne(page, 'DemoteShifted');
        await openGreetingsList(page, 3);
        await otherSessionOp(page, 'delete', { avatar_url: avatar, position: 0, expected_hash: hashGreetingText(g[0]) });

        await listToggleDefault(page, g[1]);
        expect(await storedModel(page, avatar)).toEqual({ greetings: [g[1], g[2]], defaultIndex: null });
        await expectPageMatchesServerList(page, avatar);
    });

    test('shows no default after a demote another session already made', async ({ page, browser }) => {
        const { g, avatar } = await withDefaultAtOne(page, 'DemoteAlreadyCleared');
        await openGreetingsList(page, 3);
        await withOtherSession(browser, async (other) => {
            await openCharacter(other, avatar);
            await openGreetingsList(other, 3);
            await listToggleDefault(other, g[1]);
        });
        await expect(greetingRow(page, g[1]).locator('.swipe-default')).toHaveAttribute('aria-pressed', 'false', { timeout: 10000 });
        await listToggleDefault(page, g[1]);
        await listToggleDefault(page, g[1]);
        expect(await storedModel(page, avatar)).toEqual({ greetings: g, defaultIndex: null });
        await expectPageMatchesServerList(page, avatar);
        await expect(page.locator('.toast-error')).toHaveCount(0);
    });

    test('accepts a sidebar pager edit another session already made', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`];
        const avatar = await createCharacter(page, `PagerAlreadyEdited-${s}`, g);
        await openCharacter(page, avatar);
        const edited = `Zero edited ${s}`;
        await otherSessionOp(page, 'edit', { avatar_url: avatar, position: 0, expected_hash: hashGreetingText(g[0]), text: edited });

        const saved = await page.evaluate(async (text) => {
            const { saveGreetingField } = await import('/script.js');
            return saveGreetingField(text);
        }, edited);
        expect(saved).toBe(true);
        expect(await storedModel(page, avatar)).toEqual({ greetings: [edited, g[1]], defaultIndex: 0 });
        await expectPageMatchesServerList(page, avatar);
        await expect(page.locator('.toast-error')).toHaveCount(0);
    });

    test('follows another session\'s edits of the current greeting and default', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`];
        const avatar = await createCharacter(page, `OwnEditsOnly-${s}`, g);
        await openCharacter(page, avatar);
        await page.evaluate(async () => {
            const { swipe } = await import('/script.js');
            const { SWIPE_DIRECTION, SWIPE_SOURCE } = await import('/scripts/constants.js');
            await swipe(null, SWIPE_DIRECTION.RIGHT, { source: SWIPE_SOURCE.SWIPE_PICKER, forceMesId: 0, forceSwipeId: 1 });
        });
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(g[1], { timeout: 10000 });
        await openGreetingsList(page, 3);
        const elsewhere = `One changed elsewhere ${s}`;
        await otherSessionOp(page, 'edit', { avatar_url: avatar, position: 1, expected_hash: hashGreetingText(g[1]), text: elsewhere });
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(elsewhere, { timeout: 10000 });
        expect(await page.evaluate(() => {
            // @ts-ignore
            const m = stTest.context().chat[0];
            return { mes: m.mes, swipe_id: m.swipe_id, swipes: [...m.swipes] };
        })).toEqual({ mes: elsewhere, swipe_id: 1, swipes: [g[0], elsewhere, g[2]] });

        await listToggleDefault(page, g[2]);
        expect(await storedModel(page, avatar)).toEqual({ greetings: [g[0], elsewhere, g[2]], defaultIndex: 2 });
        await expectPageMatchesServerList(page, avatar);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(g[2], { timeout: 10000 });
    });

    test('keeps the chat index when another session\'s edit arrives with a delete', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`, `Three ${s}`];
        const avatar = await createCharacter(page, `SlotShifted-${s}`, g);
        await openCharacter(page, avatar);
        await page.evaluate(async () => {
            const { swipe } = await import('/script.js');
            const { SWIPE_DIRECTION, SWIPE_SOURCE } = await import('/scripts/constants.js');
            await swipe(null, SWIPE_DIRECTION.RIGHT, { source: SWIPE_SOURCE.SWIPE_PICKER, forceMesId: 0, forceSwipeId: 2 });
        });
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(g[2], { timeout: 10000 });
        await openGreetingsList(page, 4);
        const elsewhere = `Two changed elsewhere ${s}`;
        await otherSessionOp(page, 'edit', { avatar_url: avatar, position: 2, expected_hash: hashGreetingText(g[2]), text: elsewhere });
        await otherSessionOp(page, 'delete', { avatar_url: avatar, position: 1, expected_hash: hashGreetingText(g[1]) });

        await listToggleDefault(page, g[3]);
        expect(await storedModel(page, avatar)).toEqual({ greetings: [g[0], elsewhere, g[3]], defaultIndex: 2 });

        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(g[3], { timeout: 10000 });
        const firstMessage = await page.evaluate(() => {
            // @ts-ignore
            const m = stTest.context().chat[0];
            return { mes: m.mes, swipe_id: m.swipe_id, swipes: [...m.swipes] };
        });
        expect(firstMessage).toEqual({ mes: g[3], swipe_id: 2, swipes: [g[0], elsewhere, g[3]] });
    });

    /**
     * @param {import('@playwright/test').Page} page
     * @param {object} args
     * @param {string} args.name
     * @param {string[]} args.g
     * @param {number} args.shown
     * @param {(avatar: string) => Promise<void>} args.otherSession
     * @param {string} args.expected
     */
    async function chatAfterOtherSession(page, { name, g, selectedSwipe, otherSession, expected }) {
        const avatar = await createCharacter(page, name, g);
        await openCharacter(page, avatar);
        await page.evaluate(async (selectedSwipe) => {
            const { swipe } = await import('/script.js');
            const { SWIPE_DIRECTION, SWIPE_SOURCE } = await import('/scripts/constants.js');
            await swipe(null, SWIPE_DIRECTION.RIGHT, { source: SWIPE_SOURCE.SWIPE_PICKER, forceMesId: 0, forceSwipeId: selectedSwipe });
        }, selectedSwipe);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(g[selectedSwipe], { timeout: 10000 });
        await otherSession(avatar);

        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(expected, { timeout: 10000 });
        return page.evaluate(() => {
            // @ts-ignore
            const m = stTest.context().chat[0];
            return { mes: m.mes, swipe_id: m.swipe_id, swipes: [...m.swipes] };
        });
    }

    test('keeps the current text when it is still a greeting after remote changes', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`];
        await chatAfterOtherSession(page, {
            name: `SlotStillThere-${s}`, g, selectedSwipe: 2, expected: g[2],
            otherSession: avatar => otherSessionOp(page, 'delete', { avatar_url: avatar, position: 0, expected_hash: hashGreetingText(g[0]) }),
        });
        await expect.poll(() => page.evaluate(() => {
            // @ts-ignore
            const m = stTest.context().chat[0];
            return { mes: m.mes, swipe_id: m.swipe_id, swipes: [...m.swipes] };
        }), { timeout: 10000 }).toEqual({ mes: g[2], swipe_id: 1, swipes: [g[1], g[2]] });
    });

    test('shows the default greeting when the current one is deleted', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`, `Three ${s}`];
        const firstMessage = await chatAfterOtherSession(page, {
            name: `SlotEmptyNext-${s}`, g, selectedSwipe: 1, expected: g[0],
            otherSession: avatar => otherSessionOp(page, 'delete', { avatar_url: avatar, position: 1, expected_hash: hashGreetingText(g[1]) }),
        });
        expect(firstMessage).toEqual({ mes: g[0], swipe_id: 0, swipes: [g[0], g[2], g[3]] });
    });

    test('shows the default greeting when the deleted current greeting was last', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`, `Three ${s}`];
        const firstMessage = await chatAfterOtherSession(page, {
            name: `SlotEmptyPrevious-${s}`, g, selectedSwipe: 3, expected: g[0],
            otherSession: avatar => otherSessionOp(page, 'delete', { avatar_url: avatar, position: 3, expected_hash: hashGreetingText(g[3]) }),
        });
        expect(firstMessage).toEqual({ mes: g[0], swipe_id: 0, swipes: [g[0], g[1], g[2]] });
    });

    test('tracks the current greeting as greetings around it change', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`, `Three ${s}`, `Four ${s}`];
        const [x2, x3] = [`Two changed elsewhere ${s}`, `Three changed elsewhere ${s}`];
        const firstMessage = await chatAfterOtherSession(page, {
            name: `SlotSeveral-${s}`, g, selectedSwipe: 3, expected: x3,
            otherSession: async (avatar) => {
                await otherSessionOp(page, 'edit', { avatar_url: avatar, position: 2, expected_hash: hashGreetingText(g[2]), text: x2 });
                await otherSessionOp(page, 'edit', { avatar_url: avatar, position: 3, expected_hash: hashGreetingText(g[3]), text: x3 });
                await otherSessionOp(page, 'delete', { avatar_url: avatar, position: 1, expected_hash: hashGreetingText(g[1]) });
            },
        });
        expect(firstMessage).toEqual({ mes: x3, swipe_id: 2, swipes: [g[0], x2, x3, g[4]] });
    });

    test('shows the stored default for a deleted greeting beyond the loaded window', async ({ page }) => {
        const s = stamp();
        const name = `SlotWindow-${s}`;
        const g = Array.from({ length: 14 }, (_, i) => `Greeting ${i} ${s}`);
        const avatar = await createCharacter(page, name, g);
        const stored = await page.evaluate(async ({ avatar, name, texts }) => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const contents = texts.map((mes, i) => ({ name, is_user: false, is_system: false, send_date: Date.now(), mes, extra: { greeting_id: i } }));
            const selected = await fetch('/api/chats/message/select', { method: 'POST', headers, body: JSON.stringify({ avatar_url: avatar, first_message: { refs: ['opening'], messages: [contents[0]] } }) });
            if (!selected.ok) return false;
            const first = (await selected.json()).stored.find((/** @type {any} */ x) => x.ref === 'opening').node_id;
            const added = await fetch('/api/chats/message/swipe', { method: 'POST', headers, body: JSON.stringify({ avatar_url: avatar, sibling_node_id: first, contents: contents.slice(1) }) });
            return added.ok;
        }, { avatar, name, texts: g.slice(0, 13) });
        expect(stored).toBe(true);
        await openCharacter(page, avatar);
        const loaded = await page.evaluate(() => {
            // @ts-ignore
            return [...stTest.context().chat[0].swipes];
        });
        expect(loaded).toHaveLength(14);
        expect(loaded[12]).toBeNull();
        await page.evaluate(async () => {
            const { swipe } = await import('/script.js');
            const { SWIPE_DIRECTION, SWIPE_SOURCE } = await import('/scripts/constants.js');
            await swipe(null, SWIPE_DIRECTION.RIGHT, { source: SWIPE_SOURCE.SWIPE_PICKER, forceMesId: 0, forceSwipeId: 13 });
        });
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(g[13], { timeout: 10000 });
        await otherSessionOp(page, 'delete', { avatar_url: avatar, position: 13, expected_hash: hashGreetingText(g[13]) });

        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(g[0], { timeout: 10000 });
        const firstMessage = await page.evaluate(() => {
            // @ts-ignore
            const m = stTest.context().chat[0];
            return { mes: m.mes, swipe_id: m.swipe_id };
        });
        expect(firstMessage).toEqual({ mes: g[0], swipe_id: 0 });
    });

    /**
     * @param {import('@playwright/test').Page} page
     * @param {string} personality
     */
    async function charUpdate(page, personality) {
        const refetched = page.waitForResponse(response => new URL(response.url()).pathname === '/api/characters/get', { timeout: 15000 });
        await page.evaluate(async (personality) => {
            // @ts-ignore
            const { executeSlashCommandsWithOptions } = stTest.context();
            await executeSlashCommandsWithOptions(`/char-update personality="${personality}"`);
        }, personality);
        expect((await refetched).ok()).toBe(true);
    }

    test('lands a list row edit on its own greeting after /char-update', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`];
        const avatar = await createCharacter(page, `RowOwnHashEdit-${s}`, g);
        await openCharacter(page, avatar);
        await openGreetingsList(page, 3);
        await otherSessionOp(page, 'delete', { avatar_url: avatar, position: 0, expected_hash: hashGreetingText(g[0]) });
        await charUpdate(page, `Personality ${s}`);

        const edited = `One edited ${s}`;
        await listEdit(page, g[1], edited);

        expect((await storedModel(page, avatar)).greetings).toEqual([edited, g[2]]);
        await expectPageMatchesServerList(page, avatar);
    });

    test('deletes a list row\'s own greeting after /char-update', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`];
        const avatar = await createCharacter(page, `RowOwnHashDelete-${s}`, g);
        await openCharacter(page, avatar);
        await openGreetingsList(page, 3);
        await otherSessionOp(page, 'delete', { avatar_url: avatar, position: 0, expected_hash: hashGreetingText(g[0]) });
        await charUpdate(page, `Personality ${s}`);

        await listDelete(page, g[2]);

        expect((await storedModel(page, avatar)).greetings).toEqual([g[1]]);
        await expectPageMatchesServerList(page, avatar);
    });

    test('keeps typed text and targets its own greeting while the list moves', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`];
        const avatar = await createCharacter(page, `RowOwnHashFocused-${s}`, g);
        await openCharacter(page, avatar);
        await openGreetingsList(page, 3);
        const row = greetingRow(page, g[1]);
        await row.locator('.swipe-edit').click();
        const typed = `${g[1]} and more`;
        await row.locator('.swipe-editor .cm-content').fill(typed);
        await otherSessionOp(page, 'delete', { avatar_url: avatar, position: 0, expected_hash: hashGreetingText(g[0]) });
        await expect(greetingsList(page).locator('li.swipe')).toHaveCount(2, { timeout: 10000 });
        await expect(greetingRow(page, 0).locator('.swipe-editor .cm-content')).toHaveText(typed);
        const greetingResponse = page.waitForResponse(r => r.request().postDataJSON()?.type === 'swipes.greeting');
        await greetingRow(page, 0).getByRole('button', { name: 'Save' }).click();
        expect((await bodyOf(await greetingResponse)).ok).toBe(true);
        expect((await storedModel(page, avatar)).greetings).toEqual([typed, g[2]]);
        await expectPageMatchesServerList(page, avatar);
    });

    /**
     * @param {import('@playwright/test').Page} page
     * @param {string} text
     */
    async function editFirstMessageInChat(page, text) {
        await page.locator('#chat .mes[mesid="0"] .mes_edit').click();
        await page.locator('.mes_editor .cm-content').fill(text);
        await page.locator('#chat .mes[mesid="0"] .mes_edit_done').click();
        await expect(page.locator('.mes_editor .cm-content')).toHaveCount(0);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(text, { timeout: 10000 });
    }

    /**
     * @param {import('@playwright/test').Page} page
     */
    async function firstMessageSwipesOf(page) {
        return page.evaluate(() => {
            // @ts-ignore
            const m = stTest.context().chat[0];
            return { swipes: [...m.swipes], nodeIds: m.swipe_info.map(i => i?.node_id ?? null), swipe_id: m.swipe_id };
        });
    }

    /**
     * @param {string|null} id
     */
    const isStoredId = id => typeof id === 'string' && !id.startsWith('card:');

    test('shows the card greeting for a first message edited to match it', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`];
        const avatar = await createCharacter(page, `DedupCardThenChat-${s}`, g);
        await openCharacter(page, avatar);
        const x = `Shared ${s}`;
        await openGreetingsList(page, 3);
        await listEdit(page, g[2], x);
        await page.keyboard.press('Escape');
        await expect(greetingsList(page)).toHaveCount(0);

        await editFirstMessageInChat(page, x);

        await expect.poll(async () => (await firstMessageSwipesOf(page)).swipe_id, { timeout: 10000 }).toBe(2);
        const firstMessage = await firstMessageSwipesOf(page);
        expect(firstMessage.swipes).toEqual([g[0], g[1], x]);
        expect(firstMessage.nodeIds.every(id => !isStoredId(id))).toBe(true);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(x);
    });

    test('stores the matching greeting when a card greeting is edited to the first message', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`];
        const avatar = await createCharacter(page, `DedupChatThenCard-${s}`, g);
        await openCharacter(page, avatar);
        const y = `Shared ${s}`;
        await editFirstMessageInChat(page, y);

        await openCharacter(page, avatar);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(y, { timeout: 10000 });
        await openGreetingsList(page, 3);
        await listEdit(page, g[2], y);

        await expect.poll(async () => (await firstMessageSwipesOf(page)).swipes, { timeout: 10000 }).toEqual([g[0], g[1], y]);
        const firstMessage = await firstMessageSwipesOf(page);
        expect(firstMessage.nodeIds.map(isStoredId)).toEqual([false, false, true]);
        expect(firstMessage.swipe_id).toBe(2);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(y);
    });

    test('collapses matching entries and keeps macros filled in', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`];
        const avatar = await createCharacter(page, `DedupMacros-${s}`, g);
        await openCharacter(page, avatar);
        const y = `Hello {{user}}, I am {{char}} ${s}.`;
        await page.locator('#chat .mes[mesid="0"] .mes_edit').click();
        await page.locator('.mes_editor .cm-content').fill(y);
        await page.locator('#chat .mes[mesid="0"] .mes_edit_done').click();
        await expect(page.locator('.mes_editor .cm-content')).toHaveCount(0);
        await expect.poll(async () => (await firstMessageSwipesOf(page)).swipes[0], { timeout: 10000 }).toBe(y);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).not.toContainText('{{user}}');

        await openCharacter(page, avatar);
        await openGreetingsList(page, 3);
        await listEdit(page, g[2], y);

        await expect.poll(async () => (await firstMessageSwipesOf(page)).swipes, { timeout: 10000 }).toEqual([g[0], g[1], y]);
        expect((await firstMessageSwipesOf(page)).nodeIds.map(isStoredId)).toEqual([false, false, true]);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).not.toContainText('{{');
    });

    test('reuses the stored first message for a swiped greeting edited to match', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`];
        const avatar = await createCharacter(page, `DedupSwiped-${s}`, g);
        await openCharacter(page, avatar);
        await page.locator('#chat .mes[mesid="0"] .swipe_right').first().click();
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(g[1]);
        const y = `Shared ${s}`;
        await editFirstMessageInChat(page, y);

        await openCharacter(page, avatar);
        await openGreetingsList(page, 3);
        await listEdit(page, g[1], y);

        await expect.poll(async () => (await firstMessageSwipesOf(page)).swipes, { timeout: 10000 }).toEqual([g[0], y, g[2]]);
        const firstMessage = await firstMessageSwipesOf(page);
        expect(firstMessage.swipe_id).toBe(1);
        expect(firstMessage.nodeIds.map(isStoredId)).toEqual([false, true, false]);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(y);
    });

    test('offers a greeting matching the first message up to surrounding spaces', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`];
        const avatar = await createCharacter(page, `DedupSpaces-${s}`, g);
        await openCharacter(page, avatar);
        const y = `Shared ${s}`;
        await editFirstMessageInChat(page, y);

        await openCharacter(page, avatar);
        await openGreetingsList(page, 3);
        await listEdit(page, g[2], `${y}\n`);

        await expect.poll(async () => (await firstMessageSwipesOf(page)).swipes.length, { timeout: 10000 }).toBe(4);
        const firstMessage = await firstMessageSwipesOf(page);
        expect(firstMessage.swipes.map(text => text.trim())).toEqual([g[0], y, g[1], y]);
        expect(firstMessage.nodeIds.map(isStoredId)).toEqual([false, true, false, false]);
    });

    test('deletes only the target greeting from a list reordered elsewhere', async ({ page, browser }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`, `Three ${s}`];
        const avatar = await createCharacter(page, `ServerListReordered-${s}`, g);
        await openCharacter(page, avatar);
        await openGreetingsList(page, 4);
        await withOtherSession(browser, async (other) => {
            await openCharacter(other, avatar);
            await openGreetingsList(other, 4);
            const moved = waitForGreetingResponse(other);
            await greetingRow(other, g[3]).locator('.swipe-drag').press('Home');
            expect((await bodyOf(await moved)).ok).toBe(true);
        });

        await expect(greetingRow(page, 0).locator('.swipe-text')).toHaveText(g[3], { timeout: 10000 });
        await listDelete(page, g[1]);

        expect((await storedModel(page, avatar)).greetings).toEqual([g[3], g[0], g[2]]);
        await expectPageMatchesServerList(page, avatar);
        const rows = greetingsList(page).locator('li.swipe .swipe-text');
        await expect(rows).toHaveCount(3, { timeout: 10000 });
        await expect(rows).toHaveText([g[3], g[0], g[2]]);
    });
});
