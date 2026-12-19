import { expect } from '@playwright/test';

export const testSetup = {
    /**
     * Navigates to the home page without waiting for SillyTavern to load.
     * @param {Object} params
     * @param {import('@playwright/test').Page} params.page
     */
    goST: async ({ page }) => {
        await page.goto('/');
    },

    /**
     * Waits for SillyTavern to fully load by navigating to the home page and waiting for the preloader to disappear.
     * @param {Object} params
     * @param {import('@playwright/test').Page} params.page
     */
    awaitST: async ({ page }) => {
        await page.goto('/');
        const origin = new URL(page.url()).origin;
        if (await testSetup.isLoginPage({ page })) {
            // eslint-disable-next-line playwright/no-networkidle
            await page.waitForLoadState('networkidle');
            // Try accounts from last to first: clicking a password-protected account stays on the login page
            const userSelects = page.locator('#userList .userSelect');
            const userCount = await userSelects.count();
            for (let i = userCount - 1; i >= 0; i--) {
                await userSelects.nth(i).click();
                const loggedIn = await page
                    .waitForURL(url => url.origin === origin && url.pathname !== '/login', { timeout: 3000 })
                    .then(() => true, () => false);
                if (loggedIn) {
                    break;
                }
            }
            if (await testSetup.isLoginPage({ page })) {
                throw new Error('Could not log into any account without a password.');
            }
        }
        await page.waitForFunction('document.getElementById("preloader") === null', { timeout: 0 });
        await awaitLoaderGone(page);
        await page.waitForFunction(() => window['stTest']?.ready(), null, { timeout: 0 });
    },

    /**
     * Checks if the current page is the login page by looking for a body element with the class 'login'.
     * @param {Object} params
     * @param {import('@playwright/test').Page} params.page
     */
    isLoginPage: async ({ page }) => {
        return await page.locator('body.login').count() > 0;
    },

    /**
     * On a fresh account: answers the first-run dialog, then waits as awaitST does.
     * @param {Object} params
     * @param {import('@playwright/test').Page} params.page
     */
    awaitFreshST: async ({ page }) => {
        await page.goto('/');
        await page.locator('dialog[open] .onboarding').waitFor();
        await page.locator('dialog[open] .popup-button-ok').click();
        await expect.poll(() => page.evaluate(async () => {
            // @ts-ignore
            const response = await fetch('/api/settings/get', { method: 'POST', headers: stTest.context().getRequestHeaders(), body: '{}' });
            return JSON.parse((await response.json()).settings).firstRun;
        })).toBe(false);
        await testSetup.awaitST({ page });
    },
};

/**
 * Waits until the chat `chat` of the character `avatar` holds `count` messages.
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 * @param {string} chat
 * @param {number} count
 */
export async function awaitChatMessages(page, avatar, chat, count) {
    await expect.poll(() => page.evaluate(async ({ avatar, chat }) => {
        // @ts-ignore
        const response = await fetch('/api/chats/open', { method: 'POST', headers: stTest.context().getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar, chat }) });
        return response.ok ? (await response.json()).messages.length : 0;
    }, { avatar, chat }), { timeout: 30000 }).toBe(count);
}

/**
 * @param {import('@playwright/test').Page} page
 */
export async function awaitLoaderGone(page) {
    await page.waitForFunction('document.getElementById("loader") === null', { timeout: 0 });
}

/**
 * The Characters page tab shown.
 * @param {import('@playwright/test').Page} page
 */
export function charactersPage(page) {
    return page.locator('.page-tab[data-page="characters"]:not([hidden]) .characters-page');
}

/**
 * The shown Characters tab's header button for `action` (create, import, externalImport, newGroup, tags, search, grid).
 * @param {import('@playwright/test').Page} page
 * @param {string} action
 */
export function charactersButton(page, action) {
    return charactersPage(page).locator(`[data-action="${action}"]`);
}

/**
 * The rows of the shown Characters tab's list.
 * @param {import('@playwright/test').Page} page
 */
export function characterRows(page) {
    return charactersPage(page).locator('.characters-page-rows');
}

/**
 * The search box of the shown Characters tab's list, shown.
 * @param {import('@playwright/test').Page} page
 */
export async function characterSearchBar(page) {
    const bar = charactersPage(page).locator('[id$="-character_search_bar"]');
    if (!(await bar.isVisible())) await charactersButton(page, 'search').click();
    await expect(bar).toBeVisible();
    return bar;
}

/**
 * The id prefix of the shown Characters tab's list: `characterLists().find(list => list.idPrefix === prefix)` in the
 * page finds it.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string>}
 */
export async function characterListPrefix(page) {
    const id = await charactersPage(page).locator('[id$="-character_search_bar"]').getAttribute('id');
    return String(id).replace(/-character_search_bar$/, '');
}

/**
 * Shows a Characters tab, opening one from the rail unless one is shown, and waits for its list to have started.
 * @param {import('@playwright/test').Page} page
 */
export async function openCharactersPage(page) {
    if (!(await charactersPage(page).isVisible())) {
        await page.locator('#rail [data-command="page.open.characters"]').click();
    }
    await expect(charactersButton(page, 'create')).toBeVisible({ timeout: 10000 });
    await page.evaluate(async () => {
        const { showCharactersPage } = await import('/scripts/characters-page.js');
        await showCharactersPage();
    });
}

/**
 * Opens a character's chat from a Characters tab, and waits for character info to open.
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
export async function openCharacterChatFromList(page, name) {
    await openCharactersPage(page);
    await characterRows(page).locator('.character_select', { hasText: name }).first().click();
    await expect(page.locator('#char-info-panel')).toHaveClass(/openDrawer/);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} tab
 */
export async function openInfoTab(page, tab) {
    await page.locator(`label:has(> input[name="charInfoTabs_tab"][value="${tab}"])`).click();
}

/**
 * The page reads these only on its next load.
 * @param {import('@playwright/test').Page} page
 * @param {Record<string, unknown>} entries view settings and their values
 */
export async function stateViewSettings(page, entries) {
    await page.evaluate(async (entries) => {
        const { stateSetting } = await import('/scripts/settings-state.js');
        for (const [name, value] of Object.entries(entries)) await stateSetting(name, value);
    }, entries);
}

/**
 * States settings of the shown Characters tab's list (`character_list/${key}`) in its session, as a reload reads them.
 * @param {import('@playwright/test').Page} page
 * @param {Record<string, unknown>} entries by key
 */
export async function stateCharacterListSettings(page, entries) {
    await openCharactersPage(page);
    await page.evaluate(async (entries) => {
        const { charactersPageList } = await import('/scripts/characters-page.js');
        const { stateSetting } = await import('/scripts/settings-state.js');
        const { session } = charactersPageList().view;
        for (const [key, value] of Object.entries(entries)) await stateSetting(`character_list/${key}`, value, { session });
    }, entries);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} key
 */
export async function awaitPowerUserSettingStored(page, key) {
    await expect.poll(() => page.evaluate(async (key) => {
        // @ts-ignore
        const context = stTest.context();
        const response = await fetch('/api/settings/get', { method: 'POST', headers: context.getRequestHeaders(), body: '{}' });
        const { settings } = await response.json();
        const stored = (typeof settings === 'string' ? JSON.parse(settings) : settings)?.power_user?.[key];
        return JSON.stringify(stored) === JSON.stringify(context.powerUserSettings[key]);
    }, key), { timeout: 15000 }).toBe(true);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {boolean} on
 */
export async function setStackedDrawers(page, on) {
    const checkbox = page.locator('#stackedDrawers');
    if (await checkbox.isChecked() === on) return;
    await checkbox.evaluate(el => el.click());
    await awaitPowerUserSettingStored(page, 'stacked_drawers');
    await page.waitForFunction(expected => document.body.classList.contains('stackedDrawers') === expected, on);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {boolean} on
 */
export async function setClipBehindOverlays(page, on) {
    const checkbox = page.locator('#clipBehindOverlays');
    if (await checkbox.isChecked() === on) return;
    await checkbox.evaluate(el => el.click());
    await awaitPowerUserSettingStored(page, 'clip_behind_overlays');
    await page.waitForFunction(expected => document.body.classList.contains('clipBehindOverlays') === expected, on);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} value
 */
export async function setDrawerBarPosition(page, value) {
    const select = page.locator('#drawer_bar_position');
    if (await select.inputValue() === value) return;
    await select.evaluate((el, v) => {
        el.value = v;
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
    await awaitPowerUserSettingStored(page, 'drawer_bar_position');
    await page.waitForFunction(v => ['bottom', 'left', 'right'].every(position => {
        const bodyClass = `drawerBar${position[0].toUpperCase()}${position.slice(1)}`;
        return document.body.classList.contains(bodyClass) === (v === position);
    }), value);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} value
 */
export async function setDrawerBarMobilePosition(page, value) {
    const select = page.locator('#drawer_bar_position_mobile');
    if (await select.inputValue() === value) return;
    await select.evaluate((el, v) => {
        el.value = v;
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
    await awaitPowerUserSettingStored(page, 'drawer_bar_position_mobile');
    await page.waitForFunction(v => document.body.classList.contains('drawerBarMobileBottom') === (v === 'bottom'), value);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string[]} avatars
 */
export async function cacheCharacters(page, avatars) {
    const missing = await page.evaluate(async (avatars) => {
        const { characterRepository } = await import('/scripts/character-repository.js');
        const { cacheCharacter, retainCachedCharacters } = await import('/scripts/character-store.js');
        if (!window['__testCachedAvatars']) {
            const kept = new Set();
            window['__testCachedAvatars'] = kept;
            retainCachedCharacters(() => kept);
        }
        for (const avatar of avatars) window['__testCachedAvatars'].add(avatar);
        const missing = [];
        for (const avatar of avatars) {
            const character = await characterRepository.full(avatar);
            if (character) cacheCharacter(character);
            else missing.push(avatar);
        }
        return missing;
    }, avatars);
    if (missing.length > 0) throw new Error(`cacheCharacters: no such characters: ${missing.join(', ')}`);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string[]} ids
 */
export async function cacheGroups(page, ids) {
    const missing = await page.evaluate(async (ids) => {
        const { getGroups, retainCachedGroups } = await import('/scripts/group-store.js');
        if (!window['__testCachedGroups']) {
            const kept = new Set();
            window['__testCachedGroups'] = kept;
            retainCachedGroups(() => kept);
        }
        for (const id of ids) window['__testCachedGroups'].add(id);
        const cachedGroups = await getGroups(ids);
        return ids.filter(id => !cachedGroups.has(id));
    }, ids);
    if (missing.length > 0) throw new Error(`cacheGroups: no such groups: ${missing.join(', ')}`);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @returns {Promise<string|undefined>}
 */
export async function findCharacterAvatarByName(page, name) {
    return page.evaluate(async (name) => {
        const { findCharAsync } = await import('/scripts/utils.js');
        return (await findCharAsync({ name, allowAvatar: false, insensitive: false, preferCurrentChar: false, quiet: true }))?.avatar;
    }, name);
}

/**
 * @param {import('@playwright/test').Page} page
 */
export function chatBox(page) {
    return page.locator('#chat_box .cm-content');
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {object} [options]
 * @param {string} [options.layers]
 * @param {string} [options.overlays]
 * @param {number} [options.step]
 * @returns {Promise<string[]>}
 */
export function stackMismatches(page, {
    layers = '.drawer-content, #movingDivs > *, body > .draggable',
    overlays = '',
    step = 17,
} = {}) {
    return page.evaluate(async ({ layers, overlays, step }) => {
        const { drawerOrder } = await import('/scripts/drawer-stack.js');
        const isDisplayed = (/** @type {HTMLElement} */ el) => getComputedStyle(el).display !== 'none'
            && getComputedStyle(el).visibility !== 'hidden' && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;
        const ordered = /** @type {HTMLElement[]} */ ([...document.querySelectorAll(layers)]).filter(isDisplayed)
            .sort((a, b) => drawerOrder(a) - drawerOrder(b));
        const all = [...ordered, ...(overlays ? /** @type {HTMLElement[]} */ ([...document.querySelectorAll(overlays)]).filter(isDisplayed) : [])];
        const distance = (/** @type {HTMLElement} */ el, x, y) => {
            const r = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            const radius = (/** @type {string} */ value) => Math.min(parseFloat(value) || 0, r.width / 2, r.height / 2);
            const corners = [
                [radius(style.borderTopLeftRadius), r.left, r.top, 1, 1],
                [radius(style.borderTopRightRadius), r.right, r.top, -1, 1],
                [radius(style.borderBottomRightRadius), r.right, r.bottom, -1, -1],
                [radius(style.borderBottomLeftRadius), r.left, r.bottom, 1, -1],
            ];
            for (const [rad, cx, cy, dx, dy] of corners) {
                const ox = cx + dx * rad;
                const oy = cy + dy * rad;
                if (rad > 0 && (x - ox) * dx < 0 && (y - oy) * dy < 0) return Math.hypot(x - ox, y - oy) - rad;
            }
            return Math.max(r.left - x, x - r.right, r.top - y, y - r.bottom);
        };
        const inClip = (/** @type {HTMLElement} */ el, x, y) => {
            const clip = el.style.clipPath;
            if (!clip) return true;
            const r = el.getBoundingClientRect();
            const points = clip.replace(/^polygon\(evenodd,\s*/, '').replace(/\)$/, '').split(',').map(pair => pair.trim().split(/\s+/)
                .map((v, axis) => (v.endsWith('%') ? parseFloat(v) / 100 * (axis ? r.height : r.width) : parseFloat(v))));
            const [px, py] = [x - r.left, y - r.top];
            let inside = false;
            for (let a = 0, b = points.length - 1; a < points.length; b = a++) {
                const [ax, ay] = points[a];
                const [bx, by] = points[b];
                if ((ay > py) !== (by > py) && px < (bx - ax) * (py - ay) / (by - ay) + ax) inside = !inside;
            }
            return inside;
        };
        const modal = document.querySelector('dialog:modal');
        const inTopLayer = (/** @type {HTMLElement} */ el) => el.closest('dialog, [popover]') !== null;
        const blockers = [...all, document.getElementById('top-bar'), document.getElementById('top-settings-holder')].filter(Boolean);
        const out = [];
        for (const [i, layer] of all.entries()) {
            const above = all.slice(i + 1).filter(other => !other.contains(layer) && (!layer.contains(other) || inTopLayer(other)));
            const saved = blockers.map(el => el.style.pointerEvents);
            blockers.forEach(el => { if (el !== layer && !el.contains(layer)) el.style.pointerEvents = 'none'; });
            layer.style.pointerEvents = 'auto';
            for (let x = 3; x < innerWidth; x += step) {
                for (let y = 3; y < innerHeight; y += step) {
                    const own = distance(layer, x, y);
                    if (own > -2 || above.some(other => Math.abs(distance(other, x, y)) < 2)) continue;
                    const covered = above.some(other => distance(other, x, y) < 0);
                    const shows = modal && !modal.contains(layer)
                        ? !layer.classList.contains('stackCovered') && inClip(layer, x, y)
                        : layer.contains(document.elementFromPoint(x, y));
                    if (shows === covered) out.push(`${x},${y}: ${layer.id || layer.className} ${shows ? 'shows under a cover' : 'cut where uncovered'}`);
                }
            }
            blockers.forEach((el, j) => { el.style.pointerEvents = saved[j]; });
        }
        return out;
    }, { layers, overlays, step });
}

/**
 * The text of the editor open on a card field
 * @param {import('@playwright/test').Page} page
 * @param {string} id the field's textarea id
 */
export function cardFieldEditor(page, id) {
    return page.locator('.char_info_tab_panel', { has: page.locator(`#${id}`) }).locator('.chat-editor .cm-content');
}

/**
 * Replaces the text of a card field being edited, as typed into its editor
 * @param {import('@playwright/test').Page} page
 * @param {string} id the field's textarea id
 * @param {string} text
 */
export async function fillCardField(page, id, text) {
    const editor = cardFieldEditor(page, id);
    await expect(editor).toBeVisible();
    await editor.focus();
    await page.keyboard.press('ControlOrMeta+a');
    if (text) await page.keyboard.insertText(text);
    else await page.keyboard.press('Delete');
}

/**
 * Pastes clipboard data into the editor under a locator
 * @param {import('@playwright/test').Locator} content the editor's `.cm-content`
 * @param {Record<string, string>} data the clipboard's formats
 */
export async function pasteInto(content, data) {
    await content.evaluate((element, data) => {
        const transfer = new DataTransfer();
        for (const [type, value] of Object.entries(data)) transfer.setData(type, value);
        element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
    }, data);
}

/**
 * The Personas page the window shows.
 * @param {import('@playwright/test').Page} page
 */
export const personasPage = page => page.locator('.page-tab[data-page="personas"]:not([hidden]) .personas-page');

/**
 * Runs `act` in the Personas page, opened from the tab the window shows, then shows that tab again; opened from an
 * empty tab, the page takes its place, and a new empty tab is shown.
 * @template T
 * @param {import('@playwright/test').Page} page
 * @param {(personas: import('@playwright/test').Locator) => Promise<T>} act
 * @returns {Promise<T>}
 */
export async function inPersonasPage(page, act) {
    const shown = page.locator('#tab_strip .tab-strip > [role=tab][aria-selected="true"]');
    const empty = (await shown.count()) === 0 || (await shown.textContent())?.trim() === 'New tab';
    const from = empty ? null : await shown.getAttribute('data-tab');
    await page.locator('#rail [data-command="page.open.personas"]').click();
    await expect(personasPage(page)).toBeVisible();
    const done = await act(personasPage(page));
    if (from === null) {
        await page.locator('#tab_strip .tab-strip > .tab-strip-new').click();
        await expect(personasPage(page)).toBeHidden();
    } else {
        await page.locator(`#tab_strip .tab-strip > [role=tab][data-tab="${from}"]`).click();
        await expect(page.locator(`#tab_strip .tab-strip > [role=tab][data-tab="${from}"]`)).toHaveAttribute('aria-selected', 'true');
    }
    return done;
}

/**
 * Creates a persona with the Personas page's Create button, without putting it in use
 * @param {import('@playwright/test').Page} page
 * @param {string} name a name no other persona has
 * @returns {Promise<string>} its avatar
 */
export async function createPersona(page, name) {
    return inPersonasPage(page, async (personas) => {
        await personas.locator('.personas-tools button', { hasText: 'Create' }).click();
        await page.locator('dialog[open] .popup-input').first().fill(name);
        await page.locator('dialog[open] .popup-button-ok').click();
        const row = personas.locator('.persona-row', { has: page.locator('.persona-name', { hasText: new RegExp(`^${name}$`) }) });
        await expect(row).toHaveCount(1);
        return /** @type {string} */ (await row.getAttribute('data-avatar'));
    });
}

/**
 * Puts a persona in use where the Personas page's level range says.
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
export async function usePersona(page, avatar) {
    await inPersonasPage(page, async (personas) => {
        const row = personas.locator(`.persona-row[data-avatar="${avatar}"]`);
        await row.click();
        await expect(personas.locator(`.persona-editor[data-avatar="${avatar}"]`)).toBeVisible();
        const use = personas.locator('.persona-editor .persona-use');
        if (await use.count() > 0) await use.click();
        await expect(row).toHaveClass(/persona-in-use/);
    });
}

/**
 * The personas' names and descriptions as the Personas page shows them; null for one that isn't there.
 * @param {import('@playwright/test').Page} page
 * @param {string[]} avatars
 * @returns {Promise<({ name: string, description: string } | null)[]>}
 */
export async function personaRows(page, avatars) {
    return inPersonasPage(page, async (personas) => {
        await expect(personas.locator('.persona-row').first()).toBeVisible();
        return personas.locator('.persona-row').evaluateAll((rows, avatars) => avatars.map((avatar) => {
            const row = rows.find(r => r.getAttribute('data-avatar') === avatar);
            if (!row) return null;
            return { name: row.querySelector('.persona-name .named')?.textContent ?? '', description: row.querySelector('.persona-description')?.textContent ?? '' };
        }), avatars);
    });
}

/**
 * Makes a character through the API, selects it, and leaves its character info open.
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @returns {Promise<string>} its avatar
 */
export async function createCharacterWithInfoOpen(page, name) {
    const avatar = await page.evaluate(async (name) => {
        // @ts-ignore
        const ctx = stTest.context();
        const form = new FormData();
        form.set('ch_name', name);
        const response = await fetch('/api/characters/create', { method: 'POST', headers: ctx.getRequestHeaders({ omitContentType: true }), body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        const avatar = await response.text();
        await ctx.getCharacters();
        const { selectCharacterByAvatar } = await import('/script.js');
        await selectCharacterByAvatar(avatar);
        return avatar;
    }, name);
    await page.waitForFunction(n => window['stTest'].context().name2 === n, name);
    const panel = page.locator('#char-info-panel');
    if (!(await panel.evaluate(el => el.classList.contains('openDrawer')))) await page.locator('#charInfoDrawerIcon').click();
    await expect(panel).toHaveClass(/openDrawer/);
    return avatar;
}
