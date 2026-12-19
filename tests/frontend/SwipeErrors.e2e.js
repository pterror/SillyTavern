import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage, chatBox, createPersona, usePersona } from './frontent-test-utils.js';
import { hashGreetingText } from '../../src/greeting-ops.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {string[]} greetings the first is the default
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
 */
async function openCharacter(page, avatar) {
    await openCharactersPage(page);
    await page.evaluate(async (avatar) => {
        // @ts-ignore
        await stTest.context().getCharacters();
        const { selectCharacterByAvatar } = await import('/script.js');
        await selectCharacterByAvatar(avatar);
    }, avatar);
    await expect.poll(() => page.evaluate((avatar) => {
        // @ts-ignore
        const context = stTest.context();
        return context.characters[context.characterId]?.avatar === avatar && typeof context.chat[0]?.node_id === 'string';
    }, avatar), { timeout: 10000 }).toBe(true);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string[]} members
 * @returns {Promise<string>}
 */
async function openNewGroup(page, members) {
    const id = await page.evaluate(async (members) => {
        // @ts-ignore
        const ctx = stTest.context();
        const response = await fetch('/api/groups/create', { method: 'POST', headers: ctx.getRequestHeaders(), body: JSON.stringify({ name: 'Group', members }) });
        if (!response.ok) throw new Error(`group create failed: ${response.status}`);
        return String((await response.json()).id);
    }, members);
    await page.evaluate(async (groupId) => {
        // @ts-ignore
        await stTest.context().getCharacters();
        const { openGroupById } = await import('/scripts/group-chats.js');
        await openGroupById(groupId);
    }, id);
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
    return id;
}

/**
 * Opens a second page in the same browser context, for changes the first page isn't told about
 * @param {import('@playwright/test').Page} page
 */
async function otherTab(page) {
    const other = await page.context().newPage();
    await other.goto(new URL('/', page.url()).href);
    await testSetup.awaitST({ page: other });
    return other;
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} path
 * @param {object} body
 */
async function post(page, path, body) {
    return page.evaluate(async ({ path, body }) => {
        // @ts-ignore
        const response = await fetch(path, { method: 'POST', headers: stTest.context().getRequestHeaders(), body: JSON.stringify(body) });
        return { status: response.status, body: await response.json().catch(() => null) };
    }, { path, body });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} mesId
 */
async function messageAndSwipe(page, mesId) {
    return page.evaluate((mesId) => {
        // @ts-ignore
        const m = stTest.context().chat[mesId];
        // @ts-ignore
        return { mes: m.mes, swipe_id: stTest.context().siblingsOf(m).index };
    }, mesId);
}

/**
 * Calls `swipe()` from the swipe picker to move `chat[mesId]` to sibling `swipeId`; resolves to the
 * `/api/chats/message/select` status and body, or null when `responds` is false
 * @param {import('@playwright/test').Page} page
 * @param {number} mesId
 * @param {number} swipeId
 * @param {{ responds?: boolean }} [options] responds: false when no select response is expected
 */
async function swipeTo(page, mesId, swipeId, { responds = true } = {}) {
    const switchReply = responds ? page.waitForResponse(r => new URL(r.url()).pathname === '/api/chats/message/select', { timeout: 10000 }) : Promise.resolve(null);
    await page.evaluate(async ({ mesId, swipeId }) => {
        const { swipe } = await import('/script.js');
        const { SWIPE_DIRECTION, SWIPE_SOURCE } = await import('/scripts/constants.js');
        // @ts-ignore
        const current = stTest.context().siblingsOf(stTest.context().chat[mesId]).index;
        await swipe(null, swipeId > current ? SWIPE_DIRECTION.RIGHT : SWIPE_DIRECTION.LEFT, { source: SWIPE_SOURCE.SWIPE_PICKER, forceMesId: mesId, forceSibling: await (await import('/scripts/node-navigation.js')).siblingNameAt(mesId, swipeId) });
    }, { mesId, swipeId });
    const response = await switchReply;
    return response ? { status: response.status(), body: await response.json().catch(() => null) } : null;
}

/**
 * Calls `swipe()` left or right on `chat[mesId]`; resolves to the `/api/chats/message/select` request body,
 * status and response body once `movesUnconfirmed()` is false
 * @param {import('@playwright/test').Page} page
 * @param {number} mesId
 * @param {'before' | 'after'} side
 */
async function swipeSide(page, mesId, side) {
    const switchReply = page.waitForResponse(r => new URL(r.url()).pathname === '/api/chats/message/select', { timeout: 10000 });
    await page.evaluate(async ({ mesId, side }) => {
        const { swipe } = await import('/script.js');
        const { SWIPE_DIRECTION } = await import('/scripts/constants.js');
        await swipe(null, side === 'after' ? SWIPE_DIRECTION.RIGHT : SWIPE_DIRECTION.LEFT, { forceMesId: mesId });
    }, { mesId, side });
    const response = await switchReply;
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/node-navigation.js')).movesUnconfirmed())).toBe(false);
    return { sent: response.request().postDataJSON(), status: response.status(), body: await response.json().catch(() => null) };
}

/** @param {{ status: number, body: unknown }} switchReply */
const describeReply = switchReply => (switchReply.status === 200 ? '200' : `${switchReply.status} ${JSON.stringify(switchReply.body)}`);

const notSaved = (/** @type {import('@playwright/test').Page} */ page) => page.locator('#toast-container .toast-warning', { hasText: 'Not saved' });

test.describe('swipe switch errors', () => {
    test.beforeEach(testSetup.awaitST);

    test('asks to reload on a build mismatch without writing', async ({ page }) => {
        const g = ['Zero', 'One', 'Two'];
        const avatar = await createCharacter(page, 'Stale', g);
        await openCharacter(page, avatar);
        await page.evaluate(() => document.querySelector('meta[name="st-build"]')?.setAttribute('content', 'a build before the server\'s'));
        /** @type {string[]} */
        const writes = [];
        page.on('request', r => {
            const url = new URL(r.url());
            if (r.method() !== 'GET' && url.pathname.startsWith('/api/')) writes.push(url.pathname);
        });
        const build = await page.evaluate(async () => (await fetch('/api/frontend/build', { cache: 'no-store' })).headers.get('X-ST-Build'));
        expect(build).toMatch(/./);

        const notice = page.locator('#toast-container .toast', { hasText: 'SillyTavern was updated. Reload to keep going.' });
        await expect(notice).toHaveCount(1);
        await expect(notice.getByRole('button', { name: 'Reload' })).toBeVisible();
        expect(await swipeTo(page, 0, 1, { responds: false })).toBeNull();
        await expect.poll(() => messageAndSwipe(page, 0)).toEqual({ mes: g[0], swipe_id: 0 });
        await chatBox(page).click();
        await page.keyboard.type('typed');
        const sent = await page.evaluate(async () => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            return fetch('/api/chats/message/append', { method: 'POST', headers, body: '{}' }).then(() => 'sent', (/** @type {Error} */ error) => error.name);
        });
        expect(sent).toBe('PageOutdatedError');
        // eslint-disable-next-line playwright/no-wait-for-timeout
        await page.waitForTimeout(1500);
        expect(writes).toEqual([]);
        await expect(notice).toHaveCount(1);
        await expect(notSaved(page)).toHaveCount(0);
    });

    test('moves beside greeting 0 after another tab deletes greeting 2', async ({ page }) => {
        const g = ['Zero', 'One', 'Two'];
        const avatar = await createCharacter(page, 'Gone', g);
        await openCharacter(page, avatar);
        const other = await otherTab(page);
        expect(describeReply(await post(other, '/api/characters/greetings/delete', { avatar_url: avatar, greeting_id: 2, expected_hash: hashGreetingText(g[2]) }))).toBe('200');
        await other.close();

        const switchReply = await swipeSide(page, 0, 'before');
        expect(switchReply.sent.beside).toEqual({ of: { greeting_id: 0, avatar }, side: 'before' });
        expect(switchReply.status).toBe(200);
        await expect.poll(() => messageAndSwipe(page, 0)).toEqual({ mes: g[1], swipe_id: 1 });
        await expect(notSaved(page)).toHaveCount(0);
    });

    test('shows greeting 1 as edited in another tab', async ({ page }) => {
        const g = ['Zero', 'One'];
        const avatar = await createCharacter(page, 'Changed', g);
        await openCharacter(page, avatar);
        const other = await otherTab(page);
        expect(describeReply(await post(other, '/api/characters/greetings/edit', { avatar_url: avatar, greeting_id: 1, expected_hash: hashGreetingText(g[1]), text: 'One edited' }))).toBe('200');
        await other.close();

        const switchReply = await swipeTo(page, 0, 1);
        expect(switchReply?.status).toBe(200);
        await expect.poll(() => messageAndSwipe(page, 0)).toEqual({ mes: 'One edited', swipe_id: 1 });
        await expect(notSaved(page)).toHaveCount(0);
    });

    test('reports 409 no sibling after another tab removes a group member', async ({ page }) => {
        // EventSource streams are closed so the page misses the removal and only the select request finds it.
        await page.addInitScript(() => {
            const Source = window.EventSource;
            window['openStreams'] = [];
            window.EventSource = class extends Source {
                constructor(...args) {
                    super(...args);
                    window['openStreams'].push(this);
                }
            };
        });
        await testSetup.awaitST({ page });
        const ann = await createCharacter(page, 'MemberAnn', ['Ann']);
        const bo = await createCharacter(page, 'MemberBo', ['Bo']);
        const groupId = await openNewGroup(page, [ann, bo]);
        await page.evaluate(() => window['openStreams'].forEach(stream => stream.close()));
        const other = await otherTab(page);
        expect(describeReply(await post(other, '/api/groups/members', { id: groupId, op: 'remove', avatar: bo }))).toBe('200');
        await other.close();

        const switchReply = await swipeSide(page, 0, 'after');
        expect(switchReply.sent.beside).toEqual({ of: { greeting_id: 0, avatar: ann }, side: 'after' });
        expect(switchReply).toMatchObject({ status: 409, body: { ok: false, reason: 'no sibling' } });
        await expect(notSaved(page)).toContainText('The switch to this swipe wasn\'t saved, because the swipe was deleted elsewhere. The chat is shown as it is now.');
        expect(await messageAndSwipe(page, 0)).toEqual({ mes: 'Ann', swipe_id: 0 });
        await expect(page.locator('#chat .mes[mesid="0"] .swipes-counter')).toHaveText('1\u200b/\u200b1');
    });

    test('reports 409 unknown node for a swipe deleted in another tab and shows the returned chat', async ({ page }) => {
        const avatar = await createCharacter(page, 'ReplyGone', ['Hello']);
        await openCharacter(page, avatar);
        await page.evaluate(async () => {
            // @ts-ignore
            const context = stTest.context();
            await context.sendMessageAsUser('hi');
            await context.sendAs({ name: context.name2, text: 'first' });
            await context.goToSwipe(context.chat.length - 1, await context.addSwipe(context.chat.length - 1, 'second'));
            await context.goToSwipe(context.chat.length - 1, await context.addSwipe(context.chat.length - 1, 'third'));
        });
        await expect.poll(() => messageAndSwipe(page, 2)).toEqual({ mes: 'third', swipe_id: 2 });
        const third = await page.evaluate(() => stTest.context().chat[2].node_id);
        const other = await otherTab(page);
        const deleted = await post(other, '/api/chats/message/swipe/delete', { avatar_url: avatar, node_id: third, preview: true });
        expect(deleted.status).toBe(200);
        expect(describeReply(await post(other, '/api/chats/message/swipe/delete', { avatar_url: avatar, node_id: third, confirm: deleted.body.confirm }))).toBe('200');
        await other.close();

        const switchReply = await swipeSide(page, 2, 'before');
        expect(switchReply.sent.beside).toEqual({ of: { node_id: third }, side: 'before' });
        expect(switchReply).toMatchObject({ status: 409, body: { ok: false, reason: 'unknown node' } });
        await expect(notSaved(page)).toContainText('The switch to this swipe wasn\'t saved, because the message it was made from was deleted elsewhere. The chat is shown as it is now.');
        expect(switchReply.body.shown.messages.map((/** @type {any} */ m) => m.mes)).toEqual(['Hello', 'hi']);
        await expect(page.locator('#chat .mes .mes_text')).toHaveText(['Hello', 'hi']);
        expect(await page.evaluate(() => stTest.context().chat.map(m => m.mes))).toEqual(['Hello', 'hi']);
    });

    test('warns when /api/chats/message/select is unreachable', async ({ page }) => {
        const g = ['Zero', 'One'];
        const avatar = await createCharacter(page, 'Unreached', g);
        await openCharacter(page, avatar);
        await page.route('**/api/chats/message/select', route => route.abort('connectionrefused'));

        await swipeTo(page, 0, 1, { responds: false });
        await expect(notSaved(page)).toContainText('The switch to this swipe wasn\'t saved, because the server couldn\'t be reached. The message is back as it was.');
        await expect.poll(() => messageAndSwipe(page, 0)).toEqual({ mes: g[0], swipe_id: 0 });
    });
});

test.describe('greeting macros', () => {
    test.beforeEach(testSetup.awaitST);

    test('stores the unexpanded {{user}} greeting chosen after a persona change', async ({ page }) => {
        const g = ['Hi {{user}}', '{{char}} waves at {{user}}'];
        const avatar = await createCharacter(page, 'RawMacros', g);
        await openCharacter(page, avatar);
        await usePersona(page, await createPersona(page, 'Someone else'));

        const switchReply = await swipeTo(page, 0, 1);
        expect(switchReply?.status).toBe(200);
        expect((await messageAndSwipe(page, 0)).mes).toBe(g[1]);
        await page.evaluate(async () => {
            // @ts-ignore
            await stTest.context().sendMessageAsUser('hi');
        });
        const stored = await page.evaluate(async (avatar) => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const response = await fetch('/api/chats/first-message/swipes', { method: 'POST', headers, body: JSON.stringify({ avatar_url: avatar, offset: 0, limit: 100 }) });
            return (await response.json()).swipes.filter((/** @type {any} */ a) => a.node_id != null).map((/** @type {any} */ a) => ({ mes: a.mes, greeting: a.greeting }));
        }, avatar);
        expect(stored).toEqual([{ mes: g[1], greeting: { id: 1, hash: hashGreetingText(g[1]), avatar } }]);
        await expect(notSaved(page)).toHaveCount(0);
    });
});
