import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {string} greeting
 */
async function createCharacter(page, name, greeting) {
    return page.evaluate(async ({ name, greeting }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders({ omitContentType: true });
        const form = new FormData();
        form.set('ch_name', name);
        form.set('first_mes', greeting);
        const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return response.text();
    }, { name, greeting });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {() => Promise<void>} run
 */
async function requestsDuring(page, run) {
    /** @type {{ path: string, body: any }[]} */
    const seen = [];
    const listener = (/** @type {import('@playwright/test').Request} */ request) => {
        const path = new URL(request.url()).pathname;
        if (/^\/api\/(chats|itemized-prompts|settings|groups|tokenizers|sprites|avatars|macros)\//.test(path) || ['/api/characters/chats', '/api/characters/get'].includes(path)) {
            if (path === '/api/settings/save-partial' && !/active_(character|group)/.test(request.postData() ?? '')) return;
            seen.push({ path, body: request.postDataJSON() });
        }
    };
    page.on('request', listener);
    try {
        await run();
        await page.waitForTimeout(500);
    } finally {
        page.off('request', listener);
    }
    return seen;
}

test('opens a character in one request with no extra writes', async ({ page }) => {
    await testSetup.awaitST({ page });
    await openCharacterManagementDrawer(page);
    const avatar = await createCharacter(page, 'Open', 'Welcome in.');

    await page.evaluate(async () => {
        // @ts-ignore
        await stTest.context().getCharacters();
    });
    const seen = await requestsDuring(page, async () => {
        await page.evaluate(async (avatar) => {
            const { selectCharacterByAvatar } = await import('/script.js');
            await selectCharacterByAvatar(avatar);
        }, avatar);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toContainText('Welcome in.');
    });
    const statements = seen.filter(r => r.path === '/api/settings/state');
    expect(seen.filter(r => r.path !== '/api/settings/state').map(r => r.path)).toEqual(['/api/chats/open', '/api/settings/resolve']);
    expect(seen.find(r => r.path === '/api/settings/resolve')?.body.set).toEqual({ key: 'view', equals: true });
    const notView = await page.evaluate(async (names) => {
        const { schemaOf } = await import('/scripts/setting-schemas.js');
        return names.filter(name => schemaOf(name)?.view !== true);
    }, statements.map(r => r.body.name));
    expect(notView).toEqual([]);

    const state = await page.evaluate(async (avatar) => {
        // @ts-ignore
        const context = stTest.context();
        const settings = await (await fetch('/api/settings/get', { method: 'POST', headers: context.getRequestHeaders(), body: '{}' })).json();
        const parsed = typeof settings.settings === 'string' ? JSON.parse(settings.settings) : settings.settings;
        return { active: parsed.active_character };
    }, avatar);
    expect(state).toEqual({ active: avatar });
});

