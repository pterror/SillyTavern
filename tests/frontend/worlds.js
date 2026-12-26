import { expect } from '@playwright/test';
import { act, characterEditor, currentTab, editCharacter } from './frontent-test-utils.js';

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
 * The page's worlds keyed by name, as `{ id, isGlobal }`.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<Record<string, { id: string, isGlobal: boolean }>>}
 */
export async function cachedWorlds(page) {
    return page.evaluate(async () => {
        const { newUi } = await import('/scripts/new-ui-page.js');
        return Object.fromEntries((newUi().worldbuilding.worlds() ?? []).map(world => [world.name, { id: world.id, isGlobal: world.isGlobal }]));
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
    await act(page, 'worldbuilding.setGlobal', { changes: [{ book: (await cachedWorlds(page))[name].id, isGlobal: true }] });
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
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
export async function openWorld(page, name) {
    await expect.poll(async () => Object.hasOwn(await cachedWorlds(page), name)).toBe(true);
    // CDP holds an evaluation's returned promise only weakly; rendering the page inside the evaluation can let it be
    // collected, failing it as if the page had navigated. So the world is opened after the evaluation settles.
    await page.evaluate(async (id) => {
        const { newUi } = await import('/scripts/new-ui-page.js');
        setTimeout(() => newUi().worldbuilding.openLorebook(id));
    }, (await cachedWorlds(page))[name].id);
    await expect(worldsPane(page).locator('h1.wb-landing-name')).toHaveText(name);
}

/**
 * Opens a character's own lorebook from its editor.
 * @param {import('@playwright/test').Page} page
 * @param {string} character id
 */
export async function openCharacterBook(page, character) {
    await editCharacter(page, character);
    await characterEditor(page).getByRole('button', { name: 'Open the linked world', exact: true }).click();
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
    const { json } = await act(page, 'worldbuilding.exportWorld', { book: (await cachedWorlds(page))[name].id });
    return JSON.parse(json).entries[String(uid)];
}
