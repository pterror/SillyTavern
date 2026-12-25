import { expect } from '@playwright/test';
import { currentTab } from './frontent-test-utils.js';

/**
 * The visible worldbuilding `.page-tab`; matches nothing while another tab is active.
 * @param {import('@playwright/test').Page} page
 */
export function worldsPane(page) {
    return page.locator('.page-tab[data-page="worldbuilding"]:not([hidden])');
}

/**
 * Opens the worldbuilding page via the rail's `page.open.worldbuilding`.
 * @param {import('@playwright/test').Page} page
 */
export async function showWorlds(page) {
    await page.locator('#rail [data-command="page.open.worldbuilding"]').click();
    await expect(worldsPane(page)).toBeVisible();
}

/**
 * Closes the Worlds tab; it must be the active tab.
 * @param {import('@playwright/test').Page} page
 */
export async function closeWorlds(page) {
    await currentTab(page).filter({ hasText: 'Worlds' }).locator('[data-part=close]').click();
    await expect(worldsPane(page)).toHaveCount(0);
}

/**
 * world-links.js `worlds()` keyed by name, as `{ id, isGlobal }`.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<Record<string, { id: string, isGlobal: boolean }>>}
 */
export async function cachedWorlds(page) {
    return page.evaluate(async () => {
        const { worlds } = await import('/scripts/world-links.js');
        return Object.fromEntries((worlds() ?? []).map(world => [world.name, { id: world.id, isGlobal: world.isGlobal }]));
    });
}

/**
 * Imports a world via Switch world > Import world…; waits until it is shown and in `cachedWorlds`.
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {Record<string, unknown>} [entries]
 * @param {Record<string, unknown>} [more] the world file's other fields
 */
export async function makeWorld(page, name, entries = {}, more = {}) {
    const pane = worldsPane(page);
    if (!await pane.isVisible()) await showWorlds(page);
    await pane.getByRole('button', { name: 'Switch world' }).click();
    const chooser = page.waitForEvent('filechooser');
    await pane.getByRole('menuitem', { name: 'Import world…' }).click();
    await (await chooser).setFiles({ name: `${name}.json`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...more, entries })) });
    await expect(pane.locator('h1.wb-landing-name')).toHaveText(name);
    await expect.poll(async () => Object.hasOwn(await cachedWorlds(page), name)).toBe(true);
}

/**
 * Sets the named world global via `worldbuilding.setGlobal`.
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
export async function useInEveryChat(page, name) {
    const rejected = await page.evaluate(async (name) => {
        const { worlds } = await import('/scripts/world-links.js');
        const { newUi } = await import('/scripts/new-ui-page.js');
        const world = (worlds() ?? []).find(each => each.name === name);
        if (!world) return `no world named ${name}`;
        return newUi().worldbuilding.setGlobal([{ book: world.id, isGlobal: true }]);
    }, name);
    expect(rejected).toBeNull();
}

/**
 * Deletes a world via Switch world > Delete; waits until `cachedWorlds` drops it and its tab closes.
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
export async function deleteWorld(page, name) {
    if (!Object.hasOwn(await cachedWorlds(page), name)) return;
    await openWorld(page, name);
    const pane = worldsPane(page);
    await pane.getByRole('button', { name: 'Switch world' }).click();
    await pane.getByRole('menuitem', { name: 'Delete', exact: true }).click();
    await page.locator('dialog[open] .popup-button-ok').click();
    await expect.poll(async () => Object.hasOwn(await cachedWorlds(page), name)).toBe(false);
    await expect(worldsPane(page)).toHaveCount(0);
}

/**
 * Opens the named world via world-links.js `openWorld`.
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
export async function openWorld(page, name) {
    // CDP holds an evaluation's returned promise only weakly; rendering the page inside the evaluation can let it be
    // collected, failing it as if the page had navigated. So openWorld runs in a setTimeout after it settles.
    await page.evaluate(async (name) => {
        const { openWorld } = await import('/scripts/world-links.js');
        setTimeout(() => openWorld(name));
    }, name);
    await expect(worldsPane(page).locator('h1.wb-landing-name')).toHaveText(name);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {Record<string, unknown>} [more]
 * @returns {Promise<string>} the character's id
 */
export async function makeCharacter(page, name, more = {}) {
    return page.evaluate(async ({ name, more }) => {
        const { getRequestHeaders } = await import('/scripts/request-headers.js');
        const card = { spec: 'chara_card_v2', spec_version: '2.0', data: { name, extensions: {}, ...more } };
        const form = new FormData();
        form.set('ch_name', name);
        form.set('fav', 'false');
        form.set('json_data', JSON.stringify(card));
        const response = await fetch('/api/characters/create', { method: 'POST', headers: getRequestHeaders({ omitContentType: true }), body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return (await response.json()).character;
    }, { name, more });
}

/**
 * Opens a character's own lorebook.
 * @param {import('@playwright/test').Page} page
 * @param {string} character id
 */
export async function openCharacterBook(page, character) {
    // In a setTimeout for the reason in openWorld().
    await page.evaluate(async (character) => {
        const { openCharacterBook } = await import('/scripts/world-links.js');
        setTimeout(() => openCharacterBook(character));
    }, character);
    await expect(worldsPane(page)).toBeVisible();
}

/**
 * Entry `uid` from `worldbuilding.exportWorld` output (upstream format).
 * @param {import('@playwright/test').Page} page
 * @param {string} name the world's name
 * @param {number} uid
 * @returns {Promise<any>}
 */
export async function storedEntry(page, name, uid) {
    return page.evaluate(async ({ name, uid }) => {
        const { getRequestHeaders } = await import('/scripts/request-headers.js');
        const { worlds } = await import('/scripts/world-links.js');
        const world = (worlds() ?? []).find(each => each.name === name);
        if (!world) throw new Error(`no world named ${name}`);
        const response = await fetch('/api/ui/worldbuilding.exportWorld', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ book: world.id }) });
        const exported = await response.json();
        if (!exported.ok) throw new Error(exported.error);
        return JSON.parse(exported.outcome.json).entries[String(uid)];
    }, { name, uid });
}
