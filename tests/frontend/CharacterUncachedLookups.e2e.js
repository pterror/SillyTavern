import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/** @param {import('@playwright/test').Page} page */
async function loadApp(page) {
    await testSetup.awaitST({ page });
    await page.evaluate(() => {
        window['__appReady'] = false;
        const { eventSource, eventTypes } = window['stTest'].context();
        eventSource.once(eventTypes.APP_READY, () => { window['__appReady'] = true; });
    });
    await page.waitForFunction(() => window['__appReady'], null, { timeout: 60000 });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @returns {Promise<string>}
 */
async function createUncachedCharacter(page, name) {
    const avatar = await page.evaluate(async (name) => {
        const { getRequestHeaders } = await import('./script.js');
        const form = new FormData();
        form.set('ch_name', name);
        form.set('first_mes', `Hello from ${name}.`);
        form.set('description', `Description of ${name}.`);
        const response = await fetch('/api/characters/create', { method: 'POST', headers: getRequestHeaders({ omitContentType: true }), body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return response.text();
    }, name);
    expect(await isCached(page, avatar)).toBe(false);
    return avatar;
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 * @returns {Promise<boolean>}
 */
async function isCached(page, avatar) {
    return page.evaluate(async (avatar) => {
        const { charactersStore } = await import('./scripts/character-store.js');
        return charactersStore.has(avatar);
    }, avatar);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 * @returns {Promise<{ shallow?: boolean, description?: string }|null>}
 */
async function cachedCharacter(page, avatar) {
    return page.evaluate(async (avatar) => {
        const { charactersStore } = await import('./scripts/character-store.js');
        const character = charactersStore.get(avatar);
        return character ? { shallow: character.shallow, description: character.description } : null;
    }, avatar);
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function shallowRowReads(page) {
    await page.evaluate(async () => {
        const { charactersStore } = await import('./scripts/character-store.js');
        window['__cachedShallow'] = [];
        charactersStore.onChange(change => {
            if (change.op === 'created' && change.entity?.shallow === true) window['__cachedShallow'].push(change.entity.avatar);
        });
        const { characterRepository } = await import('./scripts/character-repository.js');
        const toRow = character => {
            if (!character || characterRepository.peek(character.avatar)) return character;
            const row = { ...character, shallow: true };
            delete row.description;
            return row;
        };
        const get = characterRepository.get.bind(characterRepository);
        const getMany = characterRepository.getMany.bind(characterRepository);
        characterRepository.get = async id => toRow(await get(id));
        characterRepository.getMany = async ids => new Map([...(await getMany(ids))].map(([id, character]) => [id, toRow(character)]));
    });
}

/** @param {import('@playwright/test').Page} page */
async function currentAvatar(page) {
    return page.evaluate(async () => (await import('./script.js')).getCurrentCharacter()?.avatar ?? null);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} command
 */
async function run(page, command) {
    return page.evaluate(async (command) => (await window['stTest'].context().executeSlashCommandsWithOptions(command)).pipe, command);
}

test.describe('unloaded character readers', () => {
    test.beforeEach(async ({ page }) => {
        await loadApp(page);
        await page.route('**/api/characters/changes', route => route.fulfill({ status: 500 }));
    });

    test('opens an unloaded character with /go', async ({ page }) => {
        const name = `GoUncached ${Date.now()}`;
        const avatar = await createUncachedCharacter(page, name);

        expect(await run(page, `/go ${name}`)).toBe(name);
        await expect.poll(() => currentAvatar(page)).toBe(avatar);
    });

    test('selects the new character with /char-create select=true', async ({ page }) => {
        const name = `CreateSelect ${Date.now()}`;
        const avatar = await run(page, `/char-create name="${name}" select=true`);

        expect(avatar).toBeTruthy();
        await expect.poll(() => currentAvatar(page)).toBe(avatar);
    });

    test('returns the avatar key of an unloaded character from getCharaFilename', async ({ page }) => {
        const avatar = await createUncachedCharacter(page, `FileName ${Date.now()}`);
        const fileName = await page.evaluate(async (avatar) => (await import('./scripts/utils.js')).getCharaFilename(avatar), avatar);
        expect(fileName).toBe(avatar.replace(/\.png$/, ''));
    });

    test('keeps and opens an unloaded welcome page assistant', async ({ page }) => {
        const avatar = await createUncachedCharacter(page, `Assistant ${Date.now()}`);
        const kept = await page.evaluate(async (avatar) => {
            const { accountStorage } = await import('./scripts/util/AccountStorage.js');
            const { getPermanentAssistantAvatar } = await import('./scripts/welcome-screen.js');
            accountStorage.setItem('assistant', avatar);
            return getPermanentAssistantAvatar();
        }, avatar);
        expect(kept).toBe(avatar);

        await page.evaluate(async () => (await import('./scripts/welcome-screen.js')).openPermanentAssistantCard());
        await expect.poll(() => currentAvatar(page)).toBe(avatar);
        const stored = await page.evaluate(async () => (await import('./scripts/util/AccountStorage.js')).accountStorage.getItem('assistant'));
        expect(stored).toBe(avatar);
    });

    test('unloads a character once another opens', async ({ page }) => {
        const first = await createUncachedCharacter(page, `ReleaseFirst ${Date.now()}`);
        const second = await createUncachedCharacter(page, `ReleaseSecond ${Date.now()}`);
        const open = (avatar) => page.evaluate(async (avatar) => (await import('./script.js')).selectCharacterByAvatar(avatar), avatar);

        await open(first);
        await expect.poll(() => currentAvatar(page)).toBe(first);
        expect(await isCached(page, first)).toBe(true);

        await open(second);
        await expect.poll(() => currentAvatar(page)).toBe(second);
        await expect.poll(() => isCached(page, first), { timeout: 10000 }).toBe(false);
        expect(await isCached(page, second)).toBe(true);
    });

    test('renders an unloaded member in a group avatar', async ({ page }) => {
        const avatar = await createUncachedCharacter(page, `GroupMember ${Date.now()}`);
        const { sources, thumbnail } = await page.evaluate(async (avatar) => {
            const { getRequestHeaders } = await import('./script.js');
            const response = await fetch('/api/groups/create', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ name: `Collage ${Date.now()}`, members: [avatar] }) });
            if (!response.ok) throw new Error(`group create failed: ${response.status}`);
            const group = await response.json();
            const { getGroupAvatar } = await import('./scripts/group-chats.js');
            const element = getGroupAvatar(group);
            return { sources: element.find('img').toArray().map(img => img.getAttribute('src')), thumbnail: group.member_thumbnails?.[avatar] ?? null };
        }, avatar);
        expect(await isCached(page, avatar)).toBe(false);
        expect(thumbnail).toMatch(/^\/thumbnail\//);
        expect(sources).toEqual([thumbnail]);
    });

    test('loads the full card of a character opened with /go', async ({ page }) => {
        const name = `GoWhole ${Date.now()}`;
        const avatar = await createUncachedCharacter(page, name);
        await shallowRowReads(page);

        await run(page, `/go ${name}`);
        await expect.poll(() => currentAvatar(page)).toBe(avatar);
        expect(await cachedCharacter(page, avatar)).toEqual({ shallow: false, description: `Description of ${name}.` });
        expect(await page.evaluate(() => window['__cachedShallow'])).toEqual([]);
    });

    test('loads full member cards when a group opens', async ({ page }) => {
        const stamp = Date.now();
        const first = await createUncachedCharacter(page, `WholeMemberA ${stamp}`);
        const second = await createUncachedCharacter(page, `WholeMemberB ${stamp}`);
        await page.unroute('**/api/characters/changes');
        await shallowRowReads(page);
        await page.evaluate(async (members) => {
            const ctx = window['stTest'].context();
            const response = await fetch('/api/groups/create', { method: 'POST', headers: ctx.getRequestHeaders(), body: JSON.stringify({ name: `Whole ${Date.now()}`, members }) });
            if (!response.ok) throw new Error(`group create failed: ${response.status}`);
            const id = String((await response.json()).id);
            const { openGroupById, cacheOpenGroupMembers } = await import('./scripts/group-chats.js');
            await openGroupById(id);
            await cacheOpenGroupMembers();
        }, [first, second]);

        expect(await cachedCharacter(page, first)).toEqual({ shallow: false, description: `Description of WholeMemberA ${stamp}.` });
        expect(await cachedCharacter(page, second)).toEqual({ shallow: false, description: `Description of WholeMemberB ${stamp}.` });
        expect(await page.evaluate(() => window['__cachedShallow'])).toEqual([]);
    });
});
