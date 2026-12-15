import { test, expect } from './fixtures.js';
import { chatBox, pasteInto, testSetup } from './frontent-test-utils.js';
import { connectLlamaCpp, startLlamaCpp } from './llamacpp-mock.js';

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @returns {Promise<string>} its avatar
 */
async function createCharacter(page, name) {
    return page.evaluate(async (name) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders({ omitContentType: true });
        const form = new FormData();
        form.set('ch_name', name);
        form.set('first_mes', `Hello from ${name}.`);
        const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return (await response.text()).trim();
    }, name);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function openCharacter(page, avatar) {
    await page.evaluate(async (avatar) => {
        // @ts-ignore
        await stTest.context().getCharacters();
        const { selectCharacterByAvatar } = await import('/script.js');
        await selectCharacterByAvatar(avatar, { switchMenu: true });
    }, avatar);
    await expect.poll(() => page.evaluate(() => {
        // @ts-ignore
        return typeof stTest.context().chat[0]?.node_id;
    }), { timeout: 15000 }).toBe('string');
}

/** @type {ReturnType<typeof startLlamaCpp> | null} a local model for the chats these tests open, never one online */
let model = null;
test.afterAll(async () => {
    await (await model)?.close();
    model = null;
});

/** @param {import('@playwright/test').Page} page */
async function openSeraphina(page) {
    await page.evaluate(async () => {
        // @ts-ignore
        await stTest.context().openCharacterChat('default_Seraphina.png');
    });
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
    model ??= startLlamaCpp();
    await connectLlamaCpp(page, (await model).url);
    await expect(chatBox(page)).toHaveCount(1, { timeout: 10000 });
}

/** @param {import('@playwright/test').Page} page */
function boxText(page) {
    return page.evaluate(async () => (await import('/scripts/chat-box.js')).chatBoxText());
}

test.describe('chat box', () => {
    test('holds the typed text with a placeholder when empty', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openSeraphina(page);
        await expect(page.locator('#chat_box .cm-placeholder')).toBeVisible();
        await chatBox(page).click();
        await page.keyboard.type('Hello *there*');
        expect(await boxText(page)).toBe('Hello *there*');
    });

    test('renders text and placeholder as message text', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openSeraphina(page);
        const style = (/** @type {string} */ selector) => page.locator(selector).first().evaluate((element) => {
            const { fontSize, textAlign } = getComputedStyle(element);
            return { fontSize, textAlign };
        });
        const message = await style('#chat .mes_text .chat-text');
        await expect(page.locator('#chat_box .cm-placeholder')).toBeVisible();
        expect(await style('#chat_box .cm-content')).toEqual({ fontSize: message.fontSize, textAlign: 'start' });
        expect((await style('#chat_box .cm-placeholder')).fontSize).toBe(message.fontSize);
        await chatBox(page).click();
        await page.keyboard.type('typed');
        expect(await style('#chat_box .cm-content')).toEqual({ fontSize: message.fontSize, textAlign: 'start' });
    });

    test('shows the formatting bar above the selected text, and runs its tools on it', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openSeraphina(page);
        const bar = page.locator('.format-bar');
        await chatBox(page).click();
        await page.keyboard.type('loud');
        await expect(bar).toBeHidden();
        await page.keyboard.press('ControlOrMeta+a');
        await expect(bar).toBeVisible();
        await expect(bar.locator('button')).toHaveCount(12);
        const line = await page.locator('#chat_box .cm-line').first().boundingBox();
        const shown = await bar.boundingBox();
        if (!line || !shown) throw new Error('The line or the bar has no box');
        expect(shown.y + shown.height).toBeLessThanOrEqual(line.y + 2);
        expect(line.y - (shown.y + shown.height)).toBeLessThan(24);
        expect(shown.x).toBeLessThan(line.x + line.width);
        await bar.locator('button[data-tool="bold"]').click();
        expect(await boxText(page)).toBe('**loud**');
        await expect(chatBox(page)).toBeFocused();
        await page.keyboard.press('End');
        await expect(bar).toBeHidden();
    });

    test.describe('on a touch screen', () => {
        test.use({ hasTouch: true });

        test('pins the formatting bar above the keyboard while the box has focus', async ({ page }) => {
            await testSetup.awaitST({ page });
            await openSeraphina(page);
            const bar = page.locator('.format-bar');
            await chatBox(page).tap();
            await expect(bar).toBeVisible();
            const size = page.viewportSize();
            const shown = await bar.boundingBox();
            if (!size || !shown) throw new Error('The page or the bar has no box');
            expect(shown.x).toBe(0);
            expect(shown.width).toBe(size.width);
            expect(Math.abs(shown.y + shown.height - size.height)).toBeLessThan(1);
            const input = await page.locator('#chat_box .cm-editor').boundingBox();
            expect(input && input.y + input.height).toBeLessThanOrEqual(shown.y + 1);
            await bar.locator('button[data-tool="bold"]').tap();
            await page.keyboard.type('loud');
            expect(await boxText(page)).toBe('**loud**');
            await expect(bar).toBeVisible();
            await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).blur());
            await expect(bar).toBeHidden();
            await expect(page.locator('#chat_box .cm-editor')).toBeVisible();
            const unpinned = await page.locator('#chat_box .cm-editor').boundingBox();
            expect(unpinned && unpinned.y + unpinned.height).toBeGreaterThan(shown.y);
        });
    });

    test('makes the selection inline code on Ctrl+E', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openSeraphina(page);
        await page.evaluate(async () => {
            (await import('/scripts/view-state.js')).setViewState('enable_md_hotkeys', true);
        });
        await chatBox(page).click();
        await page.keyboard.type('loud');
        await page.keyboard.press('Control+a');
        await page.keyboard.press('Control+e');
        expect(await boxText(page)).toBe('`loud`');
    });

    test('pastes as plain text, and keeps the formatting when picked', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openSeraphina(page);
        await chatBox(page).click();
        await pasteInto(chatBox(page), { 'text/html': '<p>Hello <b>bold</b>.</p>', 'text/plain': 'Hello bold.' });
        expect(await boxText(page)).toBe('Hello bold.');
        const picker = page.locator('#chat_box .paste-picker');
        await expect(picker.locator('.paste-picker-toggle')).toContainText('Text only');
        await page.keyboard.press('Control+Alt+v');
        expect(await boxText(page)).toBe('Hello **bold**.');
        await page.keyboard.press('Control+Alt+v');
        expect(await boxText(page)).toContain('<b>bold</b>');
    });

    test('describes the macro at the cursor', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openSeraphina(page);
        await chatBox(page).click();
        await page.keyboard.type('Hi {{user}}');
        const tooltip = page.locator('#chat_box .macro-cursor-tooltip');
        await expect(tooltip).toBeVisible();
        await expect(tooltip).toContainText('{{user}}');
        const area = await page.locator('#chat_box').boundingBox();
        await page.keyboard.press('Home');
        await expect(tooltip).toHaveCount(0);
        expect(await page.locator('#chat_box').boundingBox()).toEqual(area);
    });

    test('shows typed macro values and toggles them with Ctrl+Shift+M', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openSeraphina(page);
        await chatBox(page).click();
        await page.keyboard.type('Hi {{char}} and');
        const pill = page.locator('#chat_box .macro-pill-mention');
        await expect(pill).toHaveCount(1);
        await page.keyboard.press('Control+Shift+m');
        await expect(page.locator('#chat_box .macro-pill')).toHaveCount(0);
        await page.keyboard.press('Control+Shift+m');
        await expect(pill).toHaveCount(1);
        await pill.dblclick();
        await expect(page.locator('#chat_box .macro-pill')).toHaveCount(0);
        await page.keyboard.press('End');
        await expect(pill).toHaveCount(1);
        expect(await boxText(page)).toBe('Hi {{char}} and');
    });

    test('enables spellcheck', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openSeraphina(page);
        await expect(chatBox(page)).toHaveAttribute('spellcheck', 'true');
    });

    test('deletes forward on Shift+Delete without clearing', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openSeraphina(page);
        await chatBox(page).click();
        await page.keyboard.type('abc');
        await page.keyboard.press('Home');
        await page.keyboard.press('Shift+Delete');
        expect(await boxText(page)).toBe('bc');
    });

    test('opens find and replace on Ctrl+F', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openSeraphina(page);
        await chatBox(page).click();
        await page.keyboard.type('a cat and a cat');
        await page.keyboard.press('Control+f');
        const search = page.locator('#chat_box .cm-search');
        await expect(search).toBeVisible();
        await search.locator('input[name="search"]').fill('cat');
        await search.locator('input[name="replace"]').fill('dog');
        await search.locator('button[name="replaceAll"]').click();
        expect(await boxText(page)).toBe('a dog and a dog');
    });

    test('rerenders at once when a text setting changes', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openSeraphina(page);
        await chatBox(page).click();
        await page.keyboard.type('a <b>loud</b> word');
        const bold = page.locator('#chat_box .cm-content b');
        await expect(bold).toHaveCount(1);
        const showTags = (/** @type {boolean} */ on) => page.evaluate((on) => {
            const box = /** @type {HTMLInputElement} */ (document.getElementById('encode_tags'));
            box.checked = on;
            box.dispatchEvent(new Event('input', { bubbles: true }));
        }, on);
        await showTags(true);
        await expect(bold).toHaveCount(0);
        await expect(page.locator('#chat_box .cm-content')).toContainText('<b>loud</b>');
        await showTags(false);
        await expect(bold).toHaveCount(1);
    });

    test('sends on Enter and adds a line on Shift+Enter', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openSeraphina(page);
        await page.evaluate(async () => {
            (await import('/scripts/view-state.js')).setViewState('send_on_enter', 1);
        });
        await chatBox(page).click();
        await page.keyboard.type('one');
        await page.keyboard.press('Shift+Enter');
        await page.keyboard.type('two');
        expect(await boxText(page)).toBe('one\ntwo');
        await page.keyboard.press('Enter');
        await expect.poll(() => page.evaluate(() => {
            // @ts-ignore
            return stTest.context().chat.some(m => m.is_user && m.mes === 'one\ntwo');
        })).toBe(true);
        expect(await boxText(page)).toBe('');
        await page.evaluate(() => {
            // @ts-ignore
            stTest.context().stopGeneration?.();
        });
    });

    test('suggests mentions', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openSeraphina(page);
        await chatBox(page).click();
        await page.keyboard.type('hi @');
        await expect(page.locator('.cm-tooltip-autocomplete')).toBeVisible();
        await page.keyboard.press('Escape');
    });

});

test.describe('chat box drafts', () => {
    test('keeps a draft per chat across reloads', async ({ page }) => {
        await testSetup.awaitST({ page });
        const first = await createCharacter(page, 'Draft A');
        const second = await createCharacter(page, 'Draft B');
        await openCharacter(page, first);
        await expect(chatBox(page)).toHaveCount(1, { timeout: 10000 });
        await chatBox(page).click();
        await page.keyboard.type('half a reply to A');

        const left = page.waitForRequest(request => request.url().endsWith('/api/chats/open') && (JSON.parse(request.postData() ?? '{}').leaving ?? []).some(d => d.text === 'half a reply to A'));
        await openCharacter(page, second);
        await left;
        await expect.poll(() => boxText(page)).toBe('');
        await chatBox(page).click();
        await page.keyboard.type('to B');

        await openCharacter(page, first);
        await expect.poll(() => boxText(page)).toBe('half a reply to A');

        const kept = page.waitForRequest(request => request.url().endsWith('/api/chats/draft'));
        await page.keyboard.type(', and more');
        await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
        await (await kept).response();
        await expect.poll(() => page.evaluate(async () => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const response = await fetch('/api/chats/open', { method: 'POST', headers, body: JSON.stringify({ avatar_url: stTest.context().characters[stTest.context().characterId]?.avatar }) });
            return (await response.json()).draft?.text;
        })).toBe('half a reply to A, and more');

        await page.reload();
        await testSetup.awaitST({ page });
        await openCharacter(page, second);
        await expect.poll(() => boxText(page)).toBe('to B');
    });

});
