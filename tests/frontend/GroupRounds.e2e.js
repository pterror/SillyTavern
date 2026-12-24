import { test, expect } from './fixtures.js';
import { testSetup, chatBox, connectWith, setTextStreaming } from './frontent-test-utils.js';
import { createCharacter, startLlamaCpp } from './llamacpp-mock.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

const LIST_ORDER = 1;

/** @typedef {import('@playwright/test').Page} Page */

/** @param {Page} page */
const openGroup = (page, id) => page.evaluate(async id => {
    await (await import('/scripts/group-chats.js')).openGroupById(id);
}, id);

/**
 * A group of Ada and Bo, replying in that order through `url`, open in the page.
 * @param {Page} page
 * @param {string} url
 */
async function setUp(page, url) {
    await testSetup.awaitST({ page });
    const members = [await createCharacter(page, 'Ada', ''), await createCharacter(page, 'Bo', '')];
    const id = await page.evaluate(async ({ members, LIST_ORDER }) => {
        const response = await fetch('/api/groups/create', {
            method: 'POST', headers: window['stTest'].context().getRequestHeaders(),
            body: JSON.stringify({ name: 'Round', members, activation_strategy: LIST_ORDER, auto_mode_delay: 1 }),
        });
        return String((await response.json()).id);
    }, { members, LIST_ORDER });
    await connectWith(page, {
        main_api: 'textgenerationwebui',
        'textgenerationwebui_settings.type': 'llamacpp',
        'textgenerationwebui_settings.server_urls.llamacpp': url,
    });
    await setTextStreaming(page, true);
    await openGroup(page, id);
    return id;
}

/** @param {Page} page */
const shown = page => page.evaluate(() => window['stTest'].context().chat.map(message => `${message.name}: ${message.mes}`));

/** @param {Page} page */
const stored = page => page.evaluate(async () => {
    const context = window['stTest'].context();
    const last = context.chat[context.chat.length - 1];
    if (typeof last?.node_id !== 'string') return null;
    const response = await fetch('/api/chats/ancestry', { method: 'POST', headers: context.getRequestHeaders(), body: JSON.stringify({ node_id: last.node_id }) });
    return (await response.json()).messages.map(message => `${message.name}: ${message.mes}`);
});

/**
 * @param {Page} page
 * @param {string} text
 */
async function send(page, text) {
    await chatBox(page).fill(text);
    await page.locator('#send_but').click();
}

test.describe('replies of a group', () => {
    test('come one after another, and are generated again together', async ({ page }) => {
        const mock = await startLlamaCpp({ reply: n => `Reply ${n} is here.`, pieceDelayMs: 30 });
        try {
            await setUp(page, mock.url);
            await send(page, 'Hello.');
            await expect.poll(() => shown(page), { timeout: 20000 }).toEqual([expect.stringContaining('Hello.'), 'Ada: Reply 1 is here.', 'Bo: Reply 2 is here.']);
            await expect(page.locator('#send_but')).toBeVisible();
            await expect(page.locator('#mes_stop')).toBeHidden();
            expect(await stored(page)).toEqual(await shown(page));

            await page.evaluate(() => document.getElementById('option_regenerate')?.click());
            await expect.poll(() => shown(page), { timeout: 20000 }).toEqual([expect.stringContaining('Hello.'), 'Ada: Reply 3 is here.', 'Bo: Reply 4 is here.']);
            await expect(page.locator('#send_but')).toBeVisible();
            expect(await stored(page)).toEqual(await shown(page));
            await expect(page.locator('#chat .mes[mesid="1"] .swipes-counter')).toHaveText(/2.*\/.*2/);
        } finally {
            await mock.close();
        }
    });

    test('go on while the page is away, which shows the rest when it is back', async ({ page }) => {
        const mock = await startLlamaCpp({ reply: n => `Reply ${n} ${'goes on '.repeat(15)}to its end.`, pieceDelayMs: 100 });
        try {
            await setUp(page, mock.url);
            await send(page, 'Hello.');
            await expect(page.locator('#chat .mes[mesid="1"] .mes_text')).toContainText('goes on', { timeout: 20000 });
            await page.reload();
            await expect.poll(() => shown(page), { timeout: 25000 }).toEqual([
                expect.stringContaining('Hello.'), expect.stringMatching(/^Ada: Reply 1 .*to its end\.$/), expect.stringMatching(/^Bo: Reply 2 .*to its end\.$/),
            ]);
            await expect(page.locator('#send_but')).toBeVisible();
            expect(await stored(page)).toEqual(await shown(page));
        } finally {
            await mock.close();
        }
    });

    test('stop from another window', async ({ page }) => {
        const mock = await startLlamaCpp({ reply: n => `Reply ${n} ${'goes on '.repeat(200)}`, pieceDelayMs: 50 });
        try {
            const id = await setUp(page, mock.url);
            const other = await page.context().newPage();
            await testSetup.awaitST({ page: other });
            await openGroup(other, id);
            await send(page, 'Hello.');
            await expect(page.locator('#chat .mes[mesid="1"] .mes_text')).toContainText('goes on', { timeout: 20000 });
            await expect(page.locator('#mes_stop_elsewhere')).toBeHidden();
            await other.locator('#mes_stop_elsewhere').click();
            await expect(page.locator('#send_but')).toBeVisible({ timeout: 10000 });
            await expect(other.locator('#mes_stop_elsewhere')).toBeHidden();
            expect(await shown(page)).toEqual([expect.stringContaining('Hello.'), expect.stringContaining('Ada: Reply 1 goes on')]);
            expect(await stored(page)).toEqual(await shown(page));
        } finally {
            await mock.close();
        }
    });

    test('stop in the window that asked, with none after', async ({ page }) => {
        const mock = await startLlamaCpp({ reply: n => `Reply ${n} ${'goes on '.repeat(200)}`, pieceDelayMs: 50 });
        try {
            await setUp(page, mock.url);
            await send(page, 'Hello.');
            await expect(page.locator('#chat .mes[mesid="1"] .mes_text')).toContainText('goes on', { timeout: 20000 });
            await page.locator('#mes_stop').click();
            await expect(page.locator('#send_but')).toBeVisible({ timeout: 10000 });
            await expect.poll(() => stored(page)).toEqual([expect.stringContaining('Hello.'), expect.stringContaining('Ada: Reply 1 goes on')]);
            expect(await stored(page)).toEqual(await shown(page));
            expect(mock.log.filter(({ url }) => url === '/completion')).toHaveLength(1);
        } finally {
            await mock.close();
        }
    });

    test('auto mode goes on by itself until stopped', async ({ page }) => {
        const mock = await startLlamaCpp({ reply: n => (n < 3 ? `Reply ${n}.` : `Reply ${n} ${'goes on '.repeat(200)}`), pieceDelayMs: 50 });
        try {
            await setUp(page, mock.url);
            const auto = page.locator('#rm_group_automode');
            await auto.evaluate(element => /** @type {HTMLInputElement} */ (element).click());
            await expect(auto).toBeChecked();
            await expect(page.locator('#chat .mes[mesid="2"] .mes_text')).toContainText('goes on', { timeout: 20000 });
            await page.locator('#mes_stop').click();
            await expect(auto).not.toBeChecked();
            await expect(page.locator('#send_but')).toBeVisible();
            expect(await shown(page)).toEqual(['Ada: Reply 1.', 'Bo: Reply 2.', expect.stringContaining('Ada: Reply 3 goes on')]);
        } finally {
            await mock.close();
        }
    });
});

test('replies too short are swiped, and replies to go on are continued, by the server', async ({ page }) => {
    const replies = ['Hm.', 'A longer reply is here', ' and it goes on, and on, and on until it has enough words to be done.'];
    const mock = await startLlamaCpp({ reply: n => replies[n - 1] ?? 'Too many.', pieceDelayMs: 20 });
    try {
        await setUp(page, mock.url);
        const avatar = await createCharacter(page, 'Solo', 'Hi.');
        await page.evaluate(async avatar => {
            const { setViewState } = await import('/scripts/view-state.js');
            setViewState('auto_swipe', true);
            setViewState('auto_swipe_minimum_length', 10);
            setViewState('auto_continue', { enabled: true, allow_chat_completions: false, target_length: 12 });
            const context = window['stTest'].context();
            await context.getCharacters();
            await context.openCharacterChat(avatar);
        }, avatar);
        await send(page, 'Hello.');
        await expect.poll(() => shown(page), { timeout: 20000 }).toEqual(['Solo: Hi.', expect.stringContaining('Hello.'), `Solo: ${replies[1]}${replies[2]}`]);
        await expect(page.locator('#send_but')).toBeVisible();
        await expect(page.locator('#chat .mes[mesid="2"] .swipes-counter')).toHaveText(/3.*\/.*3|2.*\/.*2/);
        expect(await stored(page)).toEqual(await shown(page));
        expect(mock.log.filter(({ url }) => url === '/completion')).toHaveLength(3);
    } finally {
        await mock.close();
    }
});
