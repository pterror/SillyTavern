import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} type
 * @param {unknown} payload
 */
async function act(page, type, payload) {
    return page.evaluate(async ({ type, payload }) => {
        const { actingSession, connected } = await import('/ui/entry.js');
        return connected.session.act(actingSession(), type, payload);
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

test.describe('settings places', () => {
    test.beforeEach(testSetup.awaitST);

    test('a preset touches the places of the settings its statements set; the level range stops at it only once applied', async ({ page }) => {
        expect((await act(page, 'presets.all.import', { name: 'Room', settings: {}, overwrite: false })).ok).toBe(true);
        await act(page, 'view.open', { key: 'settings' });
        await expect.poll(async () => (await shownSettings(page))?.levels.map(({ name }) => name)).toContain('Room');
        const room = (await shownSettings(page)).levels.find(({ name }) => name === 'Room').level;
        const statement = { set: { key: 'name', equals: 'background/name' }, aspect: 'value', value: 'tavern.jpg' };
        expect(await act(page, 'settings.statements.add', { statement, level: room })).toMatchObject({ ok: true });
        await expect.poll(async () => (await shownSettings(page))?.touches[room]).toEqual(['backgrounds', 'page/backgrounds']);
        await page.locator('#rail [data-command="page.open.backgrounds"]').click();
        const backgrounds = page.locator('.page-tab[data-page="backgrounds"]:not([hidden])');
        await expect(backgrounds.getByRole('slider', { name: 'Narrowest level', exact: true })).toBeVisible();
        await expect(backgrounds.locator('[data-kit="level-range"] [data-stop="tab"]')).toBeAttached();
        const stops = () => backgrounds.locator('[data-kit="level-range"] [data-stop]').evaluateAll(stops => stops.map(stop => stop.getAttribute('data-stop')));
        const unapplied = await stops();
        expect(unapplied).toEqual(expect.arrayContaining(['default', 'user', 'tab']));
        expect(unapplied.some(level => level?.startsWith('preset:'))).toBe(false);
        expect(await act(page, 'settings.switch', { level: room, on: true })).toMatchObject({ ok: true });
        await expect.poll(async () => (await stops()).filter(level => level?.startsWith('preset:'))).toEqual([room]);
    });

    test('lists cyclic order statements in cycles', async ({ page }) => {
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
    });

    test('backgrounds.options adds statements at the range\'s top level', async ({ page }) => {
        await act(page, 'view.open', { key: 'settings' });
        expect((await act(page, 'settings.range', { from: 'default', to: 'tab' })).ok).toBe(true);
        expect(await act(page, 'backgrounds.options', { fitting: 'cover' })).toMatchObject({ ok: true });
        await expect.poll(async () => (await shownSettings(page))?.statements.map(({ set }) => set.equals)).toEqual(expect.arrayContaining(['background/fitting']));
        expect((await act(page, 'settings.range', { from: 'default', to: 'user' })).ok).toBe(true);
        await expect.poll(async () => (await shownSettings(page))?.touches.tab).toEqual(expect.arrayContaining(['backgrounds']));
        const shown = await shownSettings(page);
        expect(shown.places.backgrounds).toEqual(expect.arrayContaining(['background/fitting', 'background/sort_order']));
        expect(shown.values['background/fitting'], 'no user-level statement').toBe('classic');
    });
});
