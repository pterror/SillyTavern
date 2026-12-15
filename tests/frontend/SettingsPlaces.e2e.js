import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} type
 * @param {unknown} payload
 */
async function act(page, type, payload) {
    return page.evaluate(async ({ type, payload }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const response = await fetch('/api/ui/action', { method: 'POST', headers, body: JSON.stringify({ type, payload }) });
        return response.json();
    }, { type, payload });
}

/**
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<any>}
 */
const shownSettings = page => page.evaluate(() => {
    // @ts-ignore
    const shown = stTest.context().newUi.settings.shown();
    return shown === undefined ? null : JSON.parse(JSON.stringify(shown));
});

/** @param {import('@playwright/test').Page} page */
async function openDrawer(page) {
    await page.locator('#leftNavDrawerIcon').click();
    await expect(page.locator('#settings_levels .settings_level_track')).toBeVisible();
}

/** @param {import('@playwright/test').Locator} slider */
const levelsOn = slider => slider.locator('.settings_level_label').evaluateAll(labels => labels.map(label => label.getAttribute('data-level')));

const drawerSlider = (/** @type {import('@playwright/test').Page} */ page) => page.locator('#settings_levels');

test.describe('the settings interface built from places', () => {
    test.beforeEach(testSetup.awaitST);

    test('lists on a place\'s slider only the presets that state something about its settings', async ({ page }) => {
        expect((await act(page, 'presets.all.import', { name: 'Room', settings: {}, overwrite: false })).ok).toBe(true);
        await act(page, 'view.open', { key: 'settings' });
        await expect.poll(async () => (await shownSettings(page))?.levels.map(({ name }) => name)).toContain('Room');
        const room = (await shownSettings(page)).levels.find(({ name }) => name === 'Room').level;
        expect((await act(page, 'settings.range', { from: 'default', to: room })).ok).toBe(true);
        const statement = { set: { key: 'name', equals: 'background/name' }, aspect: 'value', value: 'tavern.jpg' };
        expect(await act(page, 'settings.statements.add', { statement })).toMatchObject({ ok: true });
        // An import fills in what the file leaves out; the preset is to state the background alone.
        await expect.poll(async () => (await shownSettings(page))?.statements[0]).toEqual(statement);
        for (let shown = (await shownSettings(page)).statements; shown.length > 1; shown = (await shownSettings(page)).statements) {
            expect(await act(page, 'settings.statements.remove', { at: 1, saw: shown[1] })).toMatchObject({ ok: true });
        }
        expect((await act(page, 'settings.range', { from: 'default', to: 'user' })).ok).toBe(true);
        await expect.poll(async () => (await shownSettings(page))?.touches[room]).toEqual(['backgrounds']);
        await openDrawer(page);
        const drawer = await levelsOn(drawerSlider(page));
        expect(drawer).toEqual(expect.arrayContaining(['default', 'user', 'tab']));
        expect(drawer, 'a preset stating only a background is not on the AI response slider').not.toContain(room);
        expect(drawer.some(level => level?.startsWith('preset:')), 'the shipped presets state samplers').toBe(true);

        await page.locator('#rail [data-command="page.open.backgrounds"]').click();
        const backgrounds = page.locator('.page-tab[data-page="backgrounds"]:not([hidden]) .backgrounds-page .settings_level_range');
        await expect(backgrounds.locator('.settings_level_track')).toBeVisible();
        await expect.poll(async () => (await levelsOn(backgrounds)).filter(level => level?.startsWith('preset:'))).toEqual([room]);
    });

    test('edits the statements of the range\'s top level from the slider', async ({ page }) => {
        await openDrawer(page);
        const statements = drawerSlider(page).locator('.settings_statements');
        await statements.locator('.settings_statements_toggle').click();
        await statements.locator('.settings_statement_new_set').fill('chat/top_p');
        await statements.locator('.settings_statement_new_value').fill('0.42');
        await statements.locator('.settings_statement_new').click();
        await expect(statements.locator('.settings_statement').first().locator('.settings_statement_set')).toHaveText('chat/top_p');
        await statements.locator('.settings_statement_new_set').fill('chat/top_k');
        await statements.locator('.settings_statement_new_value').fill('7');
        await statements.locator('.settings_statement_new').click();
        const rows = statements.locator('.settings_statement');
        await expect(rows.first().locator('.settings_statement_set')).toHaveText('chat/top_k');
        await expect(rows.nth(1).locator('.settings_statement_set')).toHaveText('chat/top_p');
        await expect.poll(async () => (await shownSettings(page))?.values['oai_settings.top_p_openai']).toBe(0.42);

        await rows.first().locator('.settings_statement_down').click();
        await expect(rows.first().locator('.settings_statement_set')).toHaveText('chat/top_p');
        await expect(rows.nth(1).locator('.settings_statement_set')).toHaveText('chat/top_k');

        await statements.locator('.settings_statement_new_set').fill('chat/top_p');
        await statements.locator('.settings_statement_new_value').fill('"warm"');
        await statements.locator('.settings_statement_new').click();
        await expect(statements.locator('.settings_error')).toBeVisible();

        const before = await rows.count();
        await rows.first().locator('.settings_statement_remove').click();
        await expect(rows).toHaveCount(before - 1);
        await expect.poll(async () => (await shownSettings(page))?.values['oai_settings.top_p_openai']).not.toBe(0.42);

        // A move naming the statement as it no longer is, as from a tab showing an older list, is refused.
        const shown = (await shownSettings(page)).statements;
        expect(await act(page, 'settings.statements.move', { from: 0, to: 1, saw: { ...shown[0], value: 'stale' } })).toMatchObject({ ok: false });
    });

    test('states a value, switches a level and sets metadata for the settings selected in a panel', async ({ page }) => {
        await page.evaluate(async () => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const keys = { main_api: 'openai', 'oai_settings.chat_completion_source': 'openai' };
            const response = await fetch('/api/settings/save-partial', { method: 'POST', headers, body: JSON.stringify({ keys }) });
            if (!response.ok) throw new Error(`save-partial: ${response.status}`);
        });
        await page.reload();
        await testSetup.awaitST({ page });
        await openDrawer(page);
        const panel = page.locator('.settings_place[data-place="ccSamplers"]');
        await expect(panel.locator('#temp_openai')).toBeAttached();
        await panel.locator('.settings_select_toggle').click();
        await panel.locator('[data-pick="chat/temperature"]').check();
        await panel.locator('[data-pick="chat/top_p"]').check();
        await panel.locator('.settings_state_value').fill('0.65');
        await panel.locator('.settings_state').click();
        await expect.poll(async () => {
            const shown = await shownSettings(page);
            return [shown?.values['oai_settings.temp_openai'], shown?.values['oai_settings.top_p_openai']];
        }).toEqual([0.65, 0.65]);
        const stated = (await shownSettings(page)).statements[0];
        expect(stated).toEqual({
            set: { or: [{ key: 'name', equals: 'chat/temperature' }, { key: 'name', equals: 'chat/top_p' }] },
            aspect: 'value',
            value: 0.65,
        });

        await panel.locator('.settings_state_value').fill('"hot"');
        await panel.locator('.settings_state').click();
        await expect(panel.locator('.settings_select_bar .settings_error')).toBeVisible();

        // All shown: the panel's own predicate, which covers its streaming checkbox too, so a number is refused there.
        await panel.locator('.settings_pick_all').check();
        await panel.locator('.settings_state_value').fill('0.5');
        await panel.locator('.settings_state').click();
        await expect(panel.locator('.settings_select_bar .settings_error')).toContainText('Streaming');
        await panel.locator('.settings_meta_key').fill('note');
        await panel.locator('.settings_meta_value').fill('mine');
        await panel.locator('.settings_meta').click();
        await expect.poll(async () => (await shownSettings(page))?.statements[0]).toEqual({
            set: { and: [{ key: 'family', equals: 'cc' }, { or: [{ key: 'category', equals: 'streaming' }, { key: 'category', equals: 'sampling' }] }] },
            aspect: 'meta:note',
            value: 'mine',
        });

        // Temperature made a seed moves to the panel showing seeds.
        await panel.locator('.settings_pick_all').uncheck();
        await panel.locator('[data-pick="chat/temperature"]').check();
        await panel.locator('.settings_meta_key').fill('category');
        await panel.locator('.settings_meta_value').fill('seed');
        await panel.locator('.settings_meta').click();
        await expect.poll(async () => (await shownSettings(page))?.places.ccUtility).toContain('chat/temperature');
        await expect(page.locator('.settings_place[data-place="ccUtility"] #temp_openai')).toBeAttached();
        await expect(panel.locator('#temp_openai')).toHaveCount(0);

        await panel.locator('.settings_select_toggle').click();
        await panel.locator('.settings_select_toggle').click();
        await panel.locator('[data-pick="chat/top_p"]').check();
        const level = (await shownSettings(page)).levels.find(({ level }) => level.startsWith('preset:')).level;
        await panel.locator('.settings_switch_level').selectOption(level);
        await panel.locator('.settings_switch_on').selectOption('off');
        await panel.locator('.settings_switch').click();
        await expect.poll(async () => (await shownSettings(page))?.statements[0]).toEqual({
            set: { key: 'name', equals: 'chat/top_p' },
            aspect: `on:${level}`,
            value: false,
        });
    });

    test('draws a setting a statement of metadata moves into a panel from its type', async ({ page }) => {
        const gui = { key: 'name', equals: 'kobold/gui_settings' };
        for (const [aspect, value] of [['meta:family', 'cc'], ['meta:category', 'request']]) {
            expect(await act(page, 'settings.statements.add', { statement: { set: gui, aspect, value } })).toMatchObject({ ok: true });
        }
        await expect.poll(async () => (await shownSettings(page))?.places.ccOptions).toContain('kobold/gui_settings');
        const box = page.locator('.settings_place[data-place="ccOptions"] #setting_kobold_gui_settings');
        await expect(box).toBeAttached();
        const before = await box.isChecked();
        await box.evaluate(input => /** @type {HTMLInputElement} */ (input).click());
        await expect.poll(async () => (await shownSettings(page))?.values['kai_settings.gui_settings']).toBe(!before);
    });

    test('names the statements that keep a setting from settling on an order', async ({ page }) => {
        const topP = { key: 'name', equals: 'chat/top_p' };
        await act(page, 'view.open', { key: 'settings' });
        expect((await act(page, 'settings.range', { from: 'default', to: 'tab' })).ok).toBe(true);
        expect(await act(page, 'settings.statements.add', { statement: { set: topP, aspect: 'order', value: ['user'] } })).toMatchObject({ ok: true });
        expect((await act(page, 'settings.range', { from: 'default', to: 'user' })).ok).toBe(true);
        expect(await act(page, 'settings.statements.add', { statement: { set: topP, aspect: 'order', value: ['tab'] } })).toMatchObject({ ok: true });
        await expect.poll(async () => (await shownSettings(page))?.cycles).toEqual([{
            settings: ['chat/top_p'],
            statements: expect.arrayContaining([
                { level: 'tab', at: expect.any(Number), statement: { set: topP, aspect: 'order', value: ['user'] } },
                { level: 'user', at: 0, statement: { set: topP, aspect: 'order', value: ['tab'] } },
            ]),
        }]);
        await openDrawer(page);
        const shown = page.locator('#settings_levels .settings_cycle');
        await expect(shown.locator('.settings_cycle_settings')).toHaveText('chat/top_p');
        await expect(shown.locator('.settings_cycle_statement')).toHaveCount(2);
    });

    test('states a Backgrounds or Personas option at any level, in its page\'s place', async ({ page }) => {
        await act(page, 'view.open', { key: 'settings' });
        expect((await act(page, 'settings.range', { from: 'default', to: 'tab' })).ok).toBe(true);
        expect(await act(page, 'backgrounds.options', { fitting: 'cover' })).toMatchObject({ ok: true });
        expect(await act(page, 'personas.options', { sortOrder: 'za' })).toMatchObject({ ok: true });
        await expect.poll(async () => (await shownSettings(page))?.statements.map(({ set }) => set.equals)).toEqual(expect.arrayContaining(['background/fitting', 'persona/sort_order']));
        expect((await act(page, 'settings.range', { from: 'default', to: 'user' })).ok).toBe(true);
        await expect.poll(async () => (await shownSettings(page))?.touches.tab).toEqual(expect.arrayContaining(['backgrounds', 'personas']));
        const shown = await shownSettings(page);
        expect(shown.places.backgrounds).toEqual(expect.arrayContaining(['background/fitting', 'background/sort_order', 'background/tile_size']));
        expect(shown.values['background.fitting'], 'the user level states none').toBe('classic');
    });
});
