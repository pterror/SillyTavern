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
     * For `freshAccount`: clicks OK on the `.onboarding` dialog, waits for `firstRun: false` to be stored, then runs
     * awaitST.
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
 * The visible Characters page: `.characters-page` in the unhidden `.page-tab`.
 * @param {import('@playwright/test').Page} page
 */
export function charactersPage(page) {
    return page.locator('.page-tab[data-page="characters"]:not([hidden]) .characters-page');
}

/**
 * The visible Characters page's `[data-action]` header button (create, import, externalImport, tags, search,
 * grid).
 * @param {import('@playwright/test').Page} page
 * @param {string} action
 */
export function charactersButton(page, action) {
    return charactersPage(page).locator(`[data-action="${action}"]`);
}

/**
 * The visible Characters page's `.characters-page-rows`.
 * @param {import('@playwright/test').Page} page
 */
export function characterRows(page) {
    return charactersPage(page).locator('.characters-page-rows');
}

/**
 * Opens the Characters page from the rail unless it is visible, then awaits `showCharactersPage()`.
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
 * Creates characters over the API, without telling the page's own code.
 * @param {import('@playwright/test').Page} page
 * @param {string[]} names
 * @param {{ greetings?: string[], fields?: Record<string, string> }} [options] `fields`: others of the form
 *   /api/characters/create takes
 * @returns {Promise<string[]>} their ids
 */
export function createCharacters(page, names, { greetings = [], fields = {} } = {}) {
    return page.evaluate(async ({ names, greetings, fields }) => {
        const headers = window['stTest'].context().getRequestHeaders({ omitContentType: true });
        const ids = [];
        for (const name of names) {
            const form = new FormData();
            form.set('ch_name', name);
            form.set('first_mes', greetings[0] ?? '');
            for (const text of greetings.slice(1)) form.append('alternate_greetings', text);
            for (const [field, value] of Object.entries(fields)) form.set(field, value);
            const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
            if (!response.ok) throw new Error(`create failed: ${response.status}`);
            ids.push((await response.json()).character);
        }
        return ids;
    }, { names, greetings, fields });
}

/**
 * Moves characters to the recycle bin, with the messages of nobody else.
 * @param {import('@playwright/test').Page} page
 * @param {string[]} characters ids
 */
export async function deleteCharacters(page, characters) {
    const answer = await page.evaluate(async (characters) => {
        const { act, homeSession } = await import('/scripts/tab-session.js');
        return act(homeSession(), 'characters.delete', { characters, along: { alone: true } });
    }, characters);
    expect(answer.ok).toBe(true);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} character id
 * @returns {Promise<any>} the card, from /api/characters/get
 */
export function storedCharacter(page, character) {
    return page.evaluate(async (character) => {
        const headers = window['stTest'].context().getRequestHeaders();
        const response = await fetch('/api/characters/get', { method: 'POST', headers, body: JSON.stringify({ character }) });
        return response.json();
    }, character);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} character id
 * @returns {Promise<boolean>}
 */
export async function isFavorite(page, character) {
    return String((await storedCharacter(page, character)).fav) === 'true';
}

/**
 * Clicks the character `name` in the Characters page list and waits for `#char-info-panel` to open.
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
 * Stores view settings with `stateSetting`; the page reads them only on its next load.
 * @param {import('@playwright/test').Page} page
 * @param {Record<string, unknown>} entries values by setting name
 */
export async function stateViewSettings(page, entries) {
    await page.evaluate(async (entries) => {
        const { stateSetting } = await import('/scripts/settings-state.js');
        for (const [name, value] of Object.entries(entries)) await stateSetting(name, value);
    }, entries);
}

/**
 * Stores `character_list/${key}` settings in the session of the visible Characters page's list; the page reads them on
 * reload.
 * @param {import('@playwright/test').Page} page
 * @param {Record<string, unknown>} entries values by key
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
export async function setClipBehindOverlays(page, on) {
    const checkbox = page.locator('#clipBehindOverlays');
    if (await checkbox.isChecked() === on) return;
    await checkbox.evaluate(el => el.click());
    await awaitPowerUserSettingStored(page, 'clip_behind_overlays');
    await page.waitForFunction(expected => document.body.classList.contains('clipBehindOverlays') === expected, on);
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

/** The page with the messages, if its tab is in use. @param {import('@playwright/test').Page} page */
export const messagesTab =page => page.locator('.page-tab[data-page=chat]').filter({ visible: true });

/** The messages of the tab in use. @param {import('@playwright/test').Page} page */
export const messagesIn = page => messagesTab(page).getByRole('feed', { name: 'Messages' }).getByRole('article');

/** The text box for the next message. @param {import('@playwright/test').Page} page */
export const chatBox = page => messagesTab(page).getByRole('textbox', { name: 'Message', exact: true });

/**
 * Begins an edit of the message.
 * @param {import('@playwright/test').Locator} message its article
 * @returns {Promise<import('@playwright/test').Locator>} the editor, which has the focus
 */
export async function editMessage(message) {
    // A message shows its buttons once pointed at.
    await message.hover();
    await message.getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = message.getByRole('textbox', { name: 'Edit message' });
    await expect(editor).toBeFocused();
    return editor;
}

/**
 * Types a message and sends it with Enter.
 * @param {import('@playwright/test').Page} page
 * @param {string} text
 */
export async function say(page, text) {
    await chatBox(page).click();
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
}

/**
 * What an editor holds; macros and markup are drawn as something else.
 * @param {import('@playwright/test').Locator} content its `.cm-content`
 * @returns {Promise<string>}
 */
export function editorSource(content) {
    return content.evaluate(async (element) => {
        const { view } = await import('/live-editor-lib.js');
        return view.EditorView.findFromDOM(element)?.state.doc.toString() ?? '';
    });
}

/**
 * Goes to the start with these characters.
 * @param {import('@playwright/test').Page} page
 * @param {string[]} characters ids
 */
export async function beginWith(page, characters) {
    const failure = await page.evaluate(async ids => (await import('/scripts/new-ui-page.js')).newUi().characterActions('states.begin', ids), characters);
    expect(failure).toBeNull();
    await expect(chatBox(page)).toBeVisible({ timeout: 10000 });
}

/**
 * Goes to a line with these characters that has these messages after the first one's greeting.
 * @param {import('@playwright/test').Page} page
 * @param {string[]} characters ids
 * @param {({ text: string } | { as: 'character', speaker: string, text: string })[]} messages
 * @returns {Promise<string[]>} the messages' ids
 */
export async function goToLine(page, characters, messages) {
    await beginWith(page, characters);
    const ids = await page.evaluate(async ({ characters, messages }) => {
        const { act, sessionHeaderValue } = await import('/scripts/tab-session.js');
        const done = async (type, payload) => {
            const answer = await act(sessionHeaderValue(), type, payload);
            if (!answer.ok) throw new Error(`${type}: ${answer.error}`);
            return answer.outcome;
        };
        const { history } = await done('chats.start', { people: characters.map(character => ({ character })), hold: {} });
        const { messages: ids } = await done('messages.add', { history, after: null, greeting: { speaker: characters[0], id: 0 }, messages });
        await done('chats.open', { history, at: ids.at(-1) });
        return ids;
    }, { characters, messages });
    await expect(messagesIn(page)).toHaveCount(messages.length + 1);
    return ids;
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} character id
 * @returns {Promise<any[]>} the messages up to the last point with the character, as `Message` in @st/chats/protocol
 */
export function storedLine(page, character) {
    return page.evaluate(async (character) => {
        const headers = window['stTest'].context().getRequestHeaders();
        const query = async (type, payload) => {
            const answer = await (await fetch(`/api/ui/${type}`, { method: 'POST', headers, body: JSON.stringify(payload) })).json();
            if (!answer.ok) throw new Error(`${type}: ${answer.error}`);
            return answer.value;
        };
        const last = await query('states.last', { character });
        if (last === null || last.at === null) return [];
        return (await query('messages.read', { history: last.history, at: last.at, limit: 200 })).messages.reverse();
    }, character);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @returns {Promise<string>} the id of the first character of that name
 */
export function characterNamed(page, name) {
    return page.evaluate(async (name) => {
        const headers = window['stTest'].context().getRequestHeaders();
        const response = await fetch('/api/characters/find', { method: 'POST', headers, body: JSON.stringify({ name }) });
        return (await response.json()).ids[0];
    }, name);
}

/** The character that every new account has. @param {import('@playwright/test').Page} page */
export const seraphina = page => characterNamed(page, 'Seraphina');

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
    return page.evaluate(({ layers, overlays, step }) => {
        const isDisplayed = (/** @type {HTMLElement} */ el) => getComputedStyle(el).display !== 'none'
            && getComputedStyle(el).visibility !== 'hidden' && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;
        const ordered = /** @type {HTMLElement[]} */ ([...document.querySelectorAll(layers)]).filter(isDisplayed);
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
                        ? inClip(layer, x, y)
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
 * The `.cm-content` of the editor open on the card field with textarea `#id`.
 * @param {import('@playwright/test').Page} page
 * @param {string} id the field's textarea id
 */
export function cardFieldEditor(page, id) {
    return page.locator('.char_info_tab_panel', { has: page.locator(`#${id}`) }).locator('.chat-editor .cm-content');
}

/**
 * Dispatches a `paste` ClipboardEvent carrying `data` on `content`.
 * @param {import('@playwright/test').Locator} content the editor's `.cm-content`
 * @param {Record<string, string>} data clipboard values by MIME type
 */
export async function pasteInto(content, data) {
    await content.evaluate((element, data) => {
        const transfer = new DataTransfer();
        for (const [type, value] of Object.entries(data)) transfer.setData(type, value);
        element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
    }, data);
}

/**
 * The visible Personas page.
 * @param {import('@playwright/test').Page} page
 */
export const personasPage = page => page.locator('.page-tab[data-page="personas"]:not([hidden])');

/**
 * The Personas page's picture grid.
 * @param {import('@playwright/test').Locator} personas the page
 */
export const personaGrid = personas => personas.getByRole('grid', { name: 'Personas', exact: true });

/**
 * The grid's cell of `avatar`; the grid draws only the rows in view.
 * @param {import('@playwright/test').Locator} personas the page
 * @param {string} avatar
 */
export const personaCell = (personas, avatar) => personaGrid(personas).locator(`[data-item="${avatar}"]`);

/**
 * Opens the menu of `avatar`'s cell (the "More" cell after it) and presses `action`.
 * @param {import('@playwright/test').Locator} personas the page
 * @param {string} avatar
 * @param {string} action
 */
export async function personaAction(personas, avatar, action) {
    await personaCell(personas, avatar).locator('xpath=following-sibling::*[1]').click();
    await personas.page().getByRole('menu').getByRole('menuitem', { name: action, exact: true }).click();
}

/**
 * Opens `avatar` in the editor beside the grid without using it, and waits for the editor to show `name`.
 * @param {import('@playwright/test').Locator} personas the page
 * @param {string} avatar
 * @param {string} name
 */
export async function editPersona(personas, avatar, name) {
    await personaAction(personas, avatar, 'Edit');
    await expect(personas.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(name);
}

/**
 * Opens the Personas page from the rail, runs `act`, then reselects the previously selected tab. If that tab was an
 * empty "New tab", the Personas page replaced it, so this opens a new empty tab instead.
 * @template T
 * @param {import('@playwright/test').Page} page
 * @param {(personas: import('@playwright/test').Locator) => Promise<T>} act
 * @returns {Promise<T>}
 */
export async function inPersonasPage(page, act) {
    const shown = windowTabs(page).and(page.getByRole('tab', { selected: true }));
    const empty = (await shown.count()) === 0 || (await shown.locator('[data-part=title]').textContent())?.trim() === 'New tab';
    const from = empty ? null : await tabIdOf(shown);
    await page.locator('#rail [data-command="page.open.personas"]').click();
    await expect(personasPage(page)).toBeVisible();
    const done = await act(personasPage(page));
    if (from === null) {
        await newTabButton(page).click();
        await expect(personasPage(page)).toBeHidden();
    } else {
        await windowTab(page, from).click();
        await expect(windowTab(page, from)).toHaveAttribute('aria-selected', 'true');
    }
    return done;
}

/**
 * Creates a persona with the Personas page's New persona button; does not put it in use.
 * @param {import('@playwright/test').Page} page
 * @param {string} name unique among personas
 * @returns {Promise<string>} the persona's avatar
 */
export async function createPersona(page, name) {
    return inPersonasPage(page, async (personas) => {
        await personas.getByRole('button', { name: 'New persona', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'New persona', exact: true });
        await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
        await dialog.getByRole('button', { name: 'Save', exact: true }).click();
        const cell = personaGrid(personas).locator('[data-item]').filter({ has: page.locator('[data-part=title]', { hasText: new RegExp(`^${name}$`) }) });
        await expect(cell).toHaveCount(1);
        return /** @type {string} */ (await cell.getAttribute('data-item'));
    });
}

/**
 * The name and description of each avatar's persona as its editor shows them, in `avatars` order; null for an avatar
 * the grid doesn't list.
 * @param {import('@playwright/test').Page} page
 * @param {string[]} avatars
 * @returns {Promise<({ name: string, description: string } | null)[]>}
 */
export async function personaRows(page, avatars) {
    return inPersonasPage(page, async (personas) => {
        await expect(personaGrid(personas).locator('[data-item]').first()).toBeVisible();
        /** @type {({ name: string, description: string } | null)[]} */
        const rows = [];
        for (const avatar of avatars) {
            const cell = personaCell(personas, avatar);
            if (await cell.count() === 0) {
                rows.push(null);
                continue;
            }
            const name = (await cell.locator('[data-part=title]').textContent()) ?? '';
            await editPersona(personas, avatar, name);
            const description = (await personas.getByRole('textbox', { name: 'Description', exact: true }).textContent()) ?? '';
            rows.push({ name, description });
        }
        return rows;
    });
}

/**
 * Creates a character with `/api/characters/create`, selects it with `selectCharacterByAvatar`, and opens
 * `#char-info-panel`.
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @returns {Promise<string>} the character's avatar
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

/**
 * Saves settings `keys`, by upstream path as /api/settings/save-partial takes them, and waits until the server's push
 * of them reached the page: a page save before that is checked against the old hashes and refused.
 * @param {import('@playwright/test').Page} page
 * @param {Record<string, unknown>} keys
 * @param {Record<string, unknown>} [shown] the values, by the same paths, the page then holds, when the server changes
 *   them (a KoboldCpp server's `main_api: 'kobold'` shows as text completion)
 */
export async function saveSettingsKeys(page, keys, shown = keys) {
    await page.evaluate(async (keys) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const response = await fetch('/api/settings/save-partial', { method: 'POST', headers, body: JSON.stringify({ keys }) });
        if (!response.ok) throw new Error(`save-partial: ${response.status}`);
    }, keys);
    await expect.poll(() => page.evaluate(async (keys) => {
        // @ts-ignore
        const context = stTest.context();
        const { kai_settings } = await import('/scripts/kai-settings.js');
        const objects = { main_api: context.mainApi, oai_settings: context.chatCompletionSettings, textgenerationwebui_settings: context.textCompletionSettings, kai_settings, power_user: context.powerUserSettings };
        const at = (/** @type {string} */ path) => path.split('.').reduce((/** @type {any} */ value, key) => value?.[key], objects);
        return Object.keys(keys).filter(path => JSON.stringify(at(path)) !== JSON.stringify(keys[path]));
    }, shown), { timeout: 15000 }).toEqual([]);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {boolean} streaming
 */
export async function setTextStreaming(page, streaming) {
    await page.evaluate(async (streaming) => {
        const { stateSetting } = await import('/scripts/settings-state.js');
        await stateSetting('text/streaming', streaming);
    }, streaming);
}

/**
 * Saves the connection settings `keys` (`saveSettingsKeys`) and waits until the server's status check of the new
 * connection passes.
 * @param {import('@playwright/test').Page} page
 * @param {Record<string, unknown>} keys
 * @param {Record<string, unknown>} [shown] as `saveSettingsKeys` takes it
 */
export async function connectWith(page, keys, shown = keys) {
    await saveSettingsKeys(page, keys, shown);
    // @ts-ignore
    await expect.poll(() => page.evaluate(() => stTest.context().onlineStatus), { timeout: 15000 }).not.toBe('no_connection');
}

/**
 * The tabs of the window's groups (the kit's Tabs named "Tabs"), not the top strip's or tabs drawn in a page.
 * @param {import('@playwright/test').Page} page
 */
export const windowTabs = page => page.locator('#tab_strip .layout-group').getByRole('tablist', { name: 'Tabs', exact: true }).getByRole('tab');

/**
 * The top strip's tabs: the layout tabs, drawn while there are two or more.
 * @param {import('@playwright/test').Page} page
 */
export const topTabs = page => page.locator('#tab_strip > [data-kit=tabs]').getByRole('tablist', { name: 'Tabs', exact: true }).first().getByRole('tab');

/**
 * The window's tab of id `id` (its label part's `data-item`).
 * @param {import('@playwright/test').Page} page
 * @param {string} id
 */
export const windowTab = (page, id) => page.locator(`#tab_strip [role=tab]:has([data-part=tab-label][data-item="${id}"])`);

/**
 * A tab's id.
 * @param {import('@playwright/test').Locator} tab
 */
export const tabIdOf = tab => tab.locator('[data-part=tab-label]').getAttribute('data-item');

/**
 * The tab shown in the group input goes to.
 * @param {import('@playwright/test').Page} page
 */
export const currentTab = page => page.locator('#tab_strip .layout-group > [data-kit=tabs][data-focused]').getByRole('tablist', { name: 'Tabs', exact: true }).getByRole('tab', { selected: true });

/**
 * A tab's close control, which interact keeps out of the accessibility tree (Delete closes a tab by keyboard).
 * @param {import('@playwright/test').Locator} tab
 */
export const closeOf = tab => tab.locator('[data-part=close]');

/**
 * Each group's "New tab" button.
 * @param {import('@playwright/test').Page} page
 */
export const newTabButton = page => page.locator('#tab_strip .layout-group > [data-kit=tabs] > [data-part=end]').getByRole('button', { name: 'New tab' });

/**
 * Chooses `name` in the menu of `tab`; dispatched, not clicked, as a drawer the chat opened may cover the strip.
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} tab
 * @param {string} name
 */
export async function fromTabMenu(page, tab, name) {
    await tab.dispatchEvent('contextmenu', { button: 2 });
    await page.locator('[data-kit=popover]').getByRole('button', { name, exact: true }).click();
}

/**
 * Stores a theme's settings as a preset, and switches it on.
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {Record<string, string | number>} settings by setting name (`theme/…`)
 */
export async function useTheme(page, name, settings) {
    const answers = await page.evaluate(async ({ name, settings }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const act = async (/** @type {string} */ type, /** @type {object} */ payload) =>
            (await fetch(`/api/ui/${type}`, { method: 'POST', headers, body: JSON.stringify(payload) })).json();
        return [
            await act('presets.all.import', { name, settings, overwrite: false }),
            await act('presets.all.switchOn', { name }),
        ];
    }, { name, settings });
    expect(answers).toMatchObject([{ ok: true }, { ok: true }]);
}
