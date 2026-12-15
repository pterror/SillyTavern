import { test, expect } from './fixtures.js';
import { testSetup, setDrawerBarPosition, setDrawerBarMobilePosition, setStackedDrawers } from './frontent-test-utils.js';

const VIEWPORT = { width: 1400, height: 900 };

async function awaitAppReady(page) {
    await page.evaluate(() => new Promise(resolve => {
        const { eventSource, eventTypes } = window['stTest'].context();
        eventSource.once(eventTypes.APP_READY, resolve);
    }));
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} selector
 * @returns {Promise<{ top: number, bottom: number, left: number, width: number, height: number }>}
 */
function rect(page, selector) {
    return page.locator(selector).evaluate(el => {
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, width: r.width, height: r.height };
    });
}

/**
 * The chat's column, with a chat open in the active tab and no side panel open, so the main area spans the space
 * between the drawer bars
 * @param {import('@playwright/test').Page} page
 */
async function chatRect(page) {
    await page.evaluate(async () => {
        // @ts-ignore
        await stTest.context().openCharacterChat('default_Seraphina.png');
    });
    await expect(page.locator('#chat_tab')).toBeVisible();
    for (const [icon, panel] of [['#leftNavDrawerIcon', '#left-nav-panel'], ['#rightNavDrawerIcon', '#right-nav-panel'], ['#charInfoDrawerIcon', '#char-info-panel']]) {
        if (await page.locator(panel).evaluate(el => el.classList.contains('openDrawer'))) await closeByIcon(page, icon, panel);
    }
    return rect(page, '#chat_tab');
}

async function openedRect(page, selector) {
    let last = null;
    await expect.poll(async () => {
        const now = await rect(page, selector);
        const settled = last !== null && now.height > 0 && now.height === last.height && now.top === last.top;
        last = now;
        return settled;
    }).toBe(true);
    return last;
}

function barSize(page) {
    return page.evaluate(() => {
        const probe = document.createElement('div');
        probe.style.height = 'var(--topBarBlockSize)';
        document.body.append(probe);
        const size = probe.getBoundingClientRect().height;
        probe.remove();
        return size;
    });
}

async function expectBarAtTop(page) {
    const size = await barSize(page);
    const holder = await rect(page, '#top-settings-holder');
    const sheld = await rect(page, '#sheld');
    expect(holder.top).toBeCloseTo(0, 1);
    expect(holder.height).toBeCloseTo(size, 1);
    expect((await rect(page, '#top-bar')).top).toBeCloseTo(0, 1);
    expect(sheld.top).toBeCloseTo(size, 1);
}

test.describe('Drawer bar position', () => {
    test.use({ viewport: VIEWPORT });

    test.beforeEach(testSetup.awaitST);

    test.beforeEach(async ({ page }) => {
        await awaitAppReady(page);
    });

    test('places the bar at the top edge above the chat', async ({ page }) => {
        const size = await barSize(page);
        await expectBarAtTop(page);
        const holder = await rect(page, '#top-settings-holder');
        const sheld = await rect(page, '#sheld');
        const chat = await chatRect(page);
        expect(holder.left).toBeCloseTo(chat.left, 1);
        expect(holder.width).toBeCloseTo(chat.width, 1);
        // Past the rail, as wide as the drawer bar
        expect(sheld.left).toBeCloseTo(size, 1);
        expect(sheld.width).toBeCloseTo(VIEWPORT.width - size, 1);
        expect(sheld.bottom).toBeCloseTo(VIEWPORT.height - 1, 1);

        await page.locator('#user-settings-button .drawer-icon').click();
        const drawer = await openedRect(page, '#user-settings-block');
        expect(drawer.top).toBeCloseTo(size, 1);
    });

    for (const position of /** @type {const} */ (['top', 'bottom'])) {
        test(`keeps the ${position} bar and its drawers over the main area beside a pinned side panel`, async ({ page }) => {
            await setDrawerBarPosition(page, position);
            await chatRect(page);
            const holderAlone = await rect(page, '#top-settings-holder');
            await openByIcon(page, '#leftNavDrawerIcon', '#left-nav-panel');
            expectSameRect(await rect(page, '#top-settings-holder'), holderAlone);

            await page.locator('#lm_button_panel_pin').evaluate(el => el.click());
            await expect(page.locator('#lm_button_panel_pin')).toBeChecked();
            const chat = await rect(page, '#chat_tab');
            expect(chat.left).toBeGreaterThan(holderAlone.left);
            for (const selector of ['#top-bar', '#top-settings-holder']) {
                const bar = await rect(page, selector);
                expect(bar.left).toBeCloseTo(chat.left, 1);
                expect(bar.width).toBeCloseTo(chat.width, 1);
            }
            const drawer = await openByIcon(page, '#user-settings-button .drawer-icon', '#user-settings-block');
            expect(drawer.left).toBeCloseTo(chat.left, 1);
            expect(drawer.width).toBeCloseTo(chat.width, 1);
        });
    }

    test('places the bar at the bottom edge at chat width', async ({ page }) => {
        await setDrawerBarPosition(page, 'bottom');
        const size = await barSize(page);
        const holder = await rect(page, '#top-settings-holder');
        const bar = await rect(page, '#top-bar');
        const sheld = await rect(page, '#sheld');
        const chat = await chatRect(page);

        expect(holder.bottom).toBeCloseTo(VIEWPORT.height, 1);
        expect(holder.height).toBeCloseTo(size, 1);
        expect(bar.bottom).toBeCloseTo(VIEWPORT.height, 1);
        for (const r of [holder, bar]) {
            expect(r.left).toBeCloseTo(chat.left, 1);
            expect(r.width).toBeCloseTo(chat.width, 1);
        }
        expect(sheld.top).toBeCloseTo(0, 1);
        expect(sheld.bottom).toBeLessThanOrEqual(holder.top);
    });

    test('opens a drawer between the top edge and the bottom bar', async ({ page }) => {
        await setDrawerBarPosition(page, 'bottom');
        const holder = await rect(page, '#top-settings-holder');
        const icon = page.locator('#user-settings-button .drawer-icon');

        await icon.click();
        await expect(page.locator('#user-settings-block')).toHaveClass(/openDrawer/);
        const drawer = await openedRect(page, '#user-settings-block');
        expect(drawer.top).toBeCloseTo(0, 1);
        expect(drawer.bottom).toBeLessThanOrEqual(holder.top);
        expect(drawer.left).toBeCloseTo(holder.left, 1);

        await icon.click();
        await expect(page.locator('#user-settings-block')).not.toHaveClass(/openDrawer/);
        await expect(page.locator('#user-settings-block')).toBeHidden();
    });

    test('fits fullscreen character management above the bottom bar', async ({ page }) => {
        await setDrawerBarPosition(page, 'bottom');
        const holder = await rect(page, '#top-settings-holder');

        await page.locator('#rightNavDrawerIcon').click();
        await expect(page.locator('#right-nav-panel.galleryFullscreen')).toBeVisible();
        const panel = await openedRect(page, '#right-nav-panel');
        expect(panel.top).toBeCloseTo(0, 1);
        expect(panel.bottom).toBeLessThanOrEqual(holder.top + 0.5);

        await page.locator('#rightNavDrawerIcon').click();
        await expect(page.locator('#right-nav-panel')).toBeHidden();
    });

    test('keeps the bottom position after reload', async ({ page }) => {
        await setDrawerBarPosition(page, 'bottom');
        await page.reload();
        await page.waitForFunction('document.getElementById("preloader") === null', { timeout: 0 });
        await expect(page.locator('body')).toHaveClass(/\bdrawerBarBottom\b/);
        await expect(page.locator('#drawer_bar_position')).toHaveValue('bottom');
        expect((await rect(page, '#top-settings-holder')).bottom).toBeCloseTo(VIEWPORT.height, 1);
    });

});

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} selector
 * @param {string} key
 * @param {number} value
 */
async function setSettingInput(page, selector, key, value) {
    if (Number(await page.locator(selector).inputValue()) === value) return;
    const saved = page.waitForResponse(response => response.url().endsWith('/api/settings/save-partial')
        && response.ok()
        && (response.request().postData() ?? '').includes(key));
    await page.locator(selector).evaluate((el, v) => {
        el.value = String(v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
    await saved;
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {boolean} on
 */
async function setCharInfoFullscreen(page, on) {
    const panel = page.locator('#char-info-panel');
    if (await panel.evaluate(el => el.classList.contains('charInfoFullscreen')) === on) return;
    const saved = page.waitForResponse(response => response.url().endsWith('/api/settings/save-partial')
        && response.ok()
        && (response.request().postData() ?? '').includes('charInfoFullscreen'));
    await page.locator('#charInfoFullscreenToggle').evaluate(el => el.click());
    await saved;
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} n
 */
function chWidthInSheld(page, n) {
    return page.locator('#sheld').evaluate((sheld, count) => {
        const probe = document.createElement('div');
        probe.style.cssText = `position: absolute; visibility: hidden; height: 0; width: ${count}ch;`;
        sheld.append(probe);
        const width = probe.getBoundingClientRect().width;
        probe.remove();
        return width;
    }, n);
}

/**
 * The room between the rail and the drawer bar. The rail (`#rail`) lies along the left edge at desktop widths, as wide
 * as the drawer bar (`--railWidth`).
 * @param {'left'|'right'} side
 * @param {number} size the drawer bar's
 */
function spaceBeside(side, size) {
    const rail = size;
    return side === 'left'
        ? { left: rail + size, right: VIEWPORT.width, width: VIEWPORT.width - rail - size }
        : { left: rail, right: VIEWPORT.width - size, width: VIEWPORT.width - rail - size };
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} iconSelector
 * @param {string} drawerSelector
 */
async function openByIcon(page, iconSelector, drawerSelector) {
    await page.locator(iconSelector).click();
    await expect(page.locator(drawerSelector)).toHaveClass(/openDrawer/);
    return openedRect(page, drawerSelector);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} iconSelector
 * @param {string} drawerSelector
 * @param {string} pinSelector
 */
async function openPinned(page, iconSelector, drawerSelector, pinSelector) {
    await openByIcon(page, iconSelector, drawerSelector);
    await page.locator(pinSelector).evaluate(el => el.click());
    await expect(page.locator(pinSelector)).toBeChecked();
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} iconSelector
 * @param {string} drawerSelector
 */
async function closeByIcon(page, iconSelector, drawerSelector) {
    await page.locator(iconSelector).click();
    await expect(page.locator(drawerSelector)).not.toHaveClass(/openDrawer/);
    await expect(page.locator(drawerSelector)).toBeHidden();
}

for (const side of /** @type {const} */ (['left', 'right'])) {
    test.describe(`Drawer bar position, ${side}`, () => {
        test.use({ viewport: VIEWPORT });

        test.beforeEach(testSetup.awaitST);

        test.beforeEach(async ({ page }) => {
            await awaitAppReady(page);
            await setDrawerBarPosition(page, side);
        });

        test(`spans the full screen height with icons centered`, async ({ page }) => {
            const size = await barSize(page);
            const chat = await chatRect(page);
            for (const selector of ['#top-bar', '#top-settings-holder']) {
                const bar = await rect(page, selector);
                if (side === 'left') {
                    // Past the rail, as wide as the drawer bar
                    expect(bar.left).toBeCloseTo(size, 1);
                } else {
                    expect(bar.left + bar.width).toBeCloseTo(VIEWPORT.width, 1);
                }
                expect(bar.width).toBeCloseTo(size, 1);
                expect(bar.top).toBeCloseTo(0, 1);
                expect(bar.height).toBeCloseTo(VIEWPORT.height, 1);
            }

            expect(chat.width).toBeLessThan(VIEWPORT.height);
            const group = await page.locator('#top-settings-holder > .drawer').evaluateAll(all => {
                const drawers = all.filter(d => d.getBoundingClientRect().height > 0);
                return {
                    top: drawers[0].getBoundingClientRect().top,
                    bottom: drawers[drawers.length - 1].getBoundingClientRect().bottom,
                };
            });
            expect(group.bottom - group.top).toBeCloseTo(chat.width, 0);
            expect((group.top + group.bottom) / 2).toBeCloseTo(VIEWPORT.height / 2, 0);

            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(VIEWPORT.width);
        });

        test(`centers the chat beside the bar within Chat Width limits`, async ({ page }) => {
            const size = await barSize(page);
            const space = spaceBeside(side, size);
            const { chat_width: chatWidth, chat_width_max: chatWidthMax } = await page.evaluate(() => window['stTest'].context().powerUserSettings);

            const expectCentered = async (width) => {
                const chat = await chatRect(page);
                const sheld = await rect(page, '#sheld');
                expect(chat.width).toBeCloseTo(width, 0);
                expect(chat.left - space.left).toBeCloseTo(space.right - (chat.left + chat.width), 0);
                expect(sheld.top).toBeCloseTo(0, 1);
                expect(sheld.bottom).toBeCloseTo(VIEWPORT.height - 1, 1);
            };

            await expectCentered(Math.min(space.width * chatWidth / 100, await chWidthInSheld(page, chatWidthMax)));

            await setSettingInput(page, '#chat_width_max', 'chat_width_max', 500);
            await expectCentered(space.width * chatWidth / 100);

            await setSettingInput(page, '#chat_width_max', 'chat_width_max', 40);
            await expectCentered(await chWidthInSheld(page, 40));
        });

        test(`lays unpinned sidebars over the main area, and sizes it between the pinned ones with the chat centered in it`, async ({ page }) => {
            const size = await barSize(page);
            const space = spaceBeside(side, size);
            const bar = await rect(page, '#top-bar');
            const main = await rect(page, '#sheld');
            expect(main.left).toBeCloseTo(space.left, 1);
            expect(main.width).toBeCloseTo(space.width, 1);
            const alone = await chatRect(page);
            const expectChatCentered = async (area) => {
                const chat = await rect(page, '#chat_tab');
                expect(chat.width).toBeCloseTo(Math.min(alone.width, area.width), 1);
                expect(chat.left - area.left).toBeCloseTo(area.left + area.width - (chat.left + chat.width), 1);
            };
            await expectChatCentered(main);

            const left = await openByIcon(page, '#leftNavDrawerIcon', '#left-nav-panel');
            expectSameRect(await rect(page, '#sheld'), main);
            expectSameRect(await rect(page, '#chat_tab'), alone);

            await page.locator('#lm_button_panel_pin').evaluate(el => el.click());
            await expect(page.locator('#lm_button_panel_pin')).toBeChecked();
            const besideLeft = await rect(page, '#sheld');
            expect(besideLeft.left).toBeCloseTo(left.left + left.width + 1, 1);
            expect(besideLeft.left + besideLeft.width).toBeCloseTo(space.right, 1);
            await expectChatCentered(besideLeft);

            const right = await openByIcon(page, '#charInfoDrawerIcon', '#char-info-panel');
            expectSameRect(await rect(page, '#sheld'), besideLeft);

            await page.locator('#charInfo_button_panel_pin').evaluate(el => el.click());
            await expect(page.locator('#charInfo_button_panel_pin')).toBeChecked();
            const between = await rect(page, '#sheld');
            expect(between.left).toBeCloseTo(left.left + left.width + 1, 1);
            expect(between.left + between.width).toBeCloseTo(right.left - 1, 1);
            await expectChatCentered(between);
            await closeByIcon(page, '#leftNavDrawerIcon', '#left-nav-panel');

            const besideRight = await rect(page, '#sheld');
            expect(besideRight.left).toBeCloseTo(space.left, 1);
            expect(besideRight.left + besideRight.width).toBeCloseTo(right.left - 1, 1);
            await expectChatCentered(besideRight);
            await closeByIcon(page, '#charInfoDrawerIcon', '#char-info-panel');
            expectSameRect(await rect(page, '#sheld'), main);

            expect(left.left).toBeCloseTo(space.left, 1);
            expect(right.left + right.width).toBeCloseTo(space.right, 1);
            if (side === 'left') {
                expect(left.left).toBeCloseTo(bar.left + bar.width, 1);
            } else {
                expect(right.left + right.width).toBeCloseTo(bar.left, 1);
            }
            expect(left.width).toBeCloseTo(right.width, 1);
            expect(left.width).toBeCloseTo(space.width / 4, 1);
        });

        test(`keeps the sidebars' width whatever the chat width`, async ({ page }) => {
            const space = spaceBeside(side, await barSize(page));
            await setSettingInput(page, '#chat_width_max', 'chat_width_max', 40);
            const left = await openByIcon(page, '#leftNavDrawerIcon', '#left-nav-panel');
            expect(left.width).toBeCloseTo(space.width / 4, 1);
            await closeByIcon(page, '#leftNavDrawerIcon', '#left-nav-panel');
        });

        test(`opens a drawer from the top edge in line with the chat`, async ({ page }) => {
            const chat = await chatRect(page);
            const drawer = await openByIcon(page, '#user-settings-button .drawer-icon', '#user-settings-block');
            expect(drawer.top).toBeCloseTo(0, 1);
            expect(drawer.left).toBeCloseTo(chat.left, 1);
            expect(drawer.width).toBeCloseTo(chat.width, 1);
            await closeByIcon(page, '#user-settings-button .drawer-icon', '#user-settings-block');

            await openPinned(page, '#leftNavDrawerIcon', '#left-nav-panel', '#lm_button_panel_pin');
            const pinned = await rect(page, '#chat_tab');
            const beside = await openByIcon(page, '#user-settings-button .drawer-icon', '#user-settings-block');
            expect(beside.left).toBeCloseTo(pinned.left, 1);
            expect(beside.width).toBeCloseTo(pinned.width, 1);
        });

        test(`fits fullscreen character management beside the bar`, async ({ page }) => {
            const space = spaceBeside(side, await barSize(page));
            await expect(page.locator('#right-nav-panel')).toHaveClass(/galleryFullscreen/);
            const panel = await openByIcon(page, '#rightNavDrawerIcon', '#right-nav-panel');
            expect(panel.left).toBeCloseTo(space.left, 1);
            expect(panel.width).toBeCloseTo(space.width, 1);
            expect(panel.top).toBeCloseTo(0, 1);
            expect(panel.bottom).toBeCloseTo(VIEWPORT.height, 1);
            await closeByIcon(page, '#rightNavDrawerIcon', '#right-nav-panel');
        });

        test(`sizes fullscreen character info by Chat Width Max`, async ({ page }) => {
            const space = spaceBeside(side, await barSize(page));
            await setStackedDrawers(page, true);
            await setCharInfoFullscreen(page, true);
            await openByIcon(page, '#leftNavDrawerIcon', '#left-nav-panel');
            await page.locator('#lm_button_panel_pin').evaluate(el => el.click());
            await expect(page.locator('#lm_button_panel_pin')).toBeChecked();

            await setSettingInput(page, '#chat_width_max', 'chat_width_max', 500);
            let panel = await openByIcon(page, '#charInfoDrawerIcon', '#char-info-panel');
            expect(panel.left).toBeCloseTo(space.left, 1);
            expect(panel.width).toBeCloseTo(space.width, 1);
            expect(panel.top).toBeCloseTo(0, 1);
            expect(panel.bottom).toBeCloseTo(VIEWPORT.height, 1);
            await expect(page.locator('#left-nav-panel')).toBeHidden();
            await expect(page.locator('#left-nav-panel')).toHaveClass(/openDrawer/);

            await setSettingInput(page, '#chat_width_max', 'chat_width_max', 40);
            await expect(page.locator('#left-nav-panel')).toBeVisible();
            panel = await rect(page, '#char-info-panel');
            expect(panel.left - space.left).toBeCloseTo(space.right - (panel.left + panel.width), 0);
        });

    });
}

const MOBILE_VIEWPORT = { width: 412, height: 915 };

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} selector
 */
function cornerRadii(page, selector) {
    return page.locator(selector).evaluate(el => {
        const style = getComputedStyle(el);
        return [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius]
            .map(radius => parseFloat(radius));
    });
}

// Above the rail, which lies along the bottom edge at narrow widths, as tall as the bar
async function expectMobileBarAtBottom(page, viewport) {
    const size = await barSize(page);
    const holder = await rect(page, '#top-settings-holder');
    const bar = await rect(page, '#top-bar');
    for (const r of [holder, bar]) {
        expect(r.bottom).toBeCloseTo(viewport.height - size, 1);
        expect(r.left).toBeCloseTo(0, 1);
        expect(r.width).toBeCloseTo(viewport.width, 1);
    }
    expect(holder.height).toBeCloseTo(size, 1);
    const sheld = await rect(page, '#sheld');
    expect(sheld.top).toBeCloseTo(0, 1);
    expect(sheld.bottom).toBeLessThanOrEqual(holder.top);
    expect(sheld.width).toBeCloseTo(viewport.width, 1);
}

async function expectMobileBottomDrawers(page) {
    const holder = await rect(page, '#top-settings-holder');

    const drawer = await openByIcon(page, '#user-settings-button .drawer-icon', '#user-settings-block');
    expect(drawer.top).toBeCloseTo(0, 1);
    expect(drawer.bottom).toBeLessThanOrEqual(holder.top + 0.5);
    await closeByIcon(page, '#user-settings-button .drawer-icon', '#user-settings-block');

    for (const [icon, selector] of [['#rightNavDrawerIcon', '#right-nav-panel'], ['#leftNavDrawerIcon', '#left-nav-panel']]) {
        const panel = await openByIcon(page, icon, selector);
        expect(panel.top).toBeCloseTo(0, 1);
        expect(panel.bottom).toBeLessThanOrEqual(holder.top + 0.5);
        expect(await cornerRadii(page, selector)).toEqual([20, 20, 0, 0]);
        await closeByIcon(page, icon, selector);
    }
}

test.describe('Drawer bar position, mobile', () => {
    test.use({ viewport: MOBILE_VIEWPORT });

    test.beforeEach(testSetup.awaitST);

    test.beforeEach(async ({ page }) => {
        await awaitAppReady(page);
    });

    test('ignores every desktop position in the mobile layout', async ({ page }) => {
        for (const [position, bodyClass] of [['bottom', 'drawerBarBottom'], ['left', 'drawerBarLeft'], ['right', 'drawerBarRight']]) {
            await setDrawerBarPosition(page, position);
            await expect(page.locator('body')).toHaveClass(new RegExp(`\\b${bodyClass}\\b`));
            await expectBarAtTop(page);
        }
    });

    test('places the mobile top bar full width above drawers and panels', async ({ page }) => {
        const size = await barSize(page);
        await expectBarAtTop(page);
        for (const selector of ['#top-settings-holder', '#top-bar']) {
            const bar = await rect(page, selector);
            expect(bar.left).toBeCloseTo(0, 1);
            expect(bar.width).toBeCloseTo(MOBILE_VIEWPORT.width, 1);
        }
        // Above the rail along the bottom edge, as tall as the bar
        expect((await rect(page, '#sheld')).bottom).toBeCloseTo(MOBILE_VIEWPORT.height - size - 1, 1);

        const drawer = await openByIcon(page, '#user-settings-button .drawer-icon', '#user-settings-block');
        expect(drawer.top).toBeCloseTo(size, 1);
        await closeByIcon(page, '#user-settings-button .drawer-icon', '#user-settings-block');

        for (const [icon, selector] of [['#rightNavDrawerIcon', '#right-nav-panel'], ['#leftNavDrawerIcon', '#left-nav-panel']]) {
            const panel = await openByIcon(page, icon, selector);
            expect(panel.top).toBeCloseTo(size, 1);
            expect(await cornerRadii(page, selector)).toEqual([0, 0, 20, 20]);
            await closeByIcon(page, icon, selector);
        }
    });

    test('places the mobile bottom bar full width below the chat', async ({ page }) => {
        await setDrawerBarMobilePosition(page, 'bottom');
        await expect(page.locator('body')).toHaveClass(/\bdrawerBarMobileBottom\b/);
        await expectMobileBarAtBottom(page, MOBILE_VIEWPORT);
    });

    test('opens drawers and panels above the mobile bottom bar', async ({ page }) => {
        await setDrawerBarMobilePosition(page, 'bottom');
        await expect(page.locator('body')).toHaveClass(/\bdrawerBarMobileBottom\b/);
        await expectMobileBottomDrawers(page);
    });

    test('applies only the mobile bottom setting whatever the desktop position', async ({ page }) => {
        for (const position of ['bottom', 'left', 'right']) {
            await setDrawerBarPosition(page, position);
            await setDrawerBarMobilePosition(page, 'bottom');
            await expect(page.locator('body')).toHaveClass(/\bdrawerBarMobileBottom\b/);
            await expectMobileBarAtBottom(page, MOBILE_VIEWPORT);
        }
    });

    test('keeps the mobile bottom position after reload', async ({ page }) => {
        await setDrawerBarMobilePosition(page, 'bottom');
        await page.reload();
        await page.waitForFunction('document.getElementById("preloader") === null', { timeout: 0 });
        await expect(page.locator('body')).toHaveClass(/\bdrawerBarMobileBottom\b/);
        await expect(page.locator('#drawer_bar_position_mobile')).toHaveValue('bottom');
        await expectMobileBarAtBottom(page, MOBILE_VIEWPORT);
    });
});

test.describe('Drawer bar position, mobile setting on a wide window', () => {
    test.use({ viewport: VIEWPORT });

    test.beforeEach(testSetup.awaitST);

    test.beforeEach(async ({ page }) => {
        await awaitAppReady(page);
    });

    test('ignores the mobile bottom position on desktop', async ({ page }) => {
        await setDrawerBarMobilePosition(page, 'bottom');
        await expectBarAtTop(page);
        const holder = await rect(page, '#top-settings-holder');
        const chat = await chatRect(page);
        expect(holder.left).toBeCloseTo(chat.left, 1);
        expect(holder.width).toBeCloseTo(chat.width, 1);
    });

    test('ignores the mobile bottom position with a left desktop bar', async ({ page }) => {
        await setDrawerBarPosition(page, 'left');
        await setDrawerBarMobilePosition(page, 'bottom');
        const size = await barSize(page);
        for (const selector of ['#top-bar', '#top-settings-holder']) {
            const bar = await rect(page, selector);
            // Past the rail, as wide as the bar
            expect(bar.left).toBeCloseTo(size, 1);
            expect(bar.width).toBeCloseTo(size, 1);
            expect(bar.top).toBeCloseTo(0, 1);
            expect(bar.height).toBeCloseTo(VIEWPORT.height, 1);
        }
        expect((await rect(page, '#sheld')).top).toBeCloseTo(0, 1);
    });
});

function expectSameRect(actual, expected) {
    for (const key of /** @type {const} */ (['top', 'bottom', 'left', 'width', 'height'])) {
        expect(actual[key], key).toBeCloseTo(expected[key], 1);
    }
}

async function barLayout(page) {
    return {
        bar: await rect(page, '#top-bar'),
        holder: await rect(page, '#top-settings-holder'),
        sheld: await rect(page, '#sheld'),
        sheldPaddingBottom: await page.locator('#sheld').evaluate(el => getComputedStyle(el).paddingBottom),
    };
}

function setPwa(page, on) {
    return page.evaluate(value => document.body.classList.toggle('PWA', value), on);
}

for (const [layout, viewport, setPosition] of /** @type {const} */ ([
    ['desktop', VIEWPORT, setDrawerBarPosition],
    ['mobile', MOBILE_VIEWPORT, setDrawerBarMobilePosition],
])) {
    test.describe(`Drawer bar position, ${layout}, home-screen app outside iOS`, () => {
        test.use({ viewport });

        test.beforeEach(testSetup.awaitST);

        test.beforeEach(async ({ page }) => {
            await awaitAppReady(page);
        });

        test('places the top and bottom bar and chat as in a browser tab', async ({ page }) => {
            for (const position of ['top', 'bottom']) {
                await setPosition(page, position);
                const inTab = await barLayout(page);
                await setPwa(page, true);
                const inApp = await barLayout(page);
                for (const key of /** @type {const} */ (['bar', 'holder', 'sheld'])) {
                    expectSameRect(inApp[key], inTab[key]);
                }
                expect(inApp.sheldPaddingBottom).toBe(inTab.sheldPaddingBottom);
                await setPwa(page, false);
            }
        });
    });
}

const MOBILE_STYLES = /\/css\/mobile-styles\.css(\?|$)/;

/**
 * @param {import('@playwright/test').Page} page
 */
function forceIosCss(page) {
    return page.route(MOBILE_STYLES, async route => {
        const response = await route.fetch();
        const css = (await response.text()).replace('@supports (-webkit-touch-callout: none)', '@supports (display: block)');
        await route.fulfill({ response, body: css, headers: { ...response.headers(), 'cache-control': 'no-store' } });
    });
}

function iosCssApplies(page) {
    return page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--pwaSafeAreaBottom') !== '');
}

async function reloadST(page) {
    await page.reload();
    await page.waitForFunction('document.getElementById("preloader") === null', { timeout: 0 });
    await awaitAppReady(page);
}

const IOS_DRAWERS = /** @type {const} */ ([
    ['#user-settings-button .drawer-icon', '#user-settings-block'],
    ['#leftNavDrawerIcon', '#left-nav-panel'],
    ['#charInfoDrawerIcon', '#char-info-panel'],
    ['#rightNavDrawerIcon', '#right-nav-panel'],
]);

/**
 * @param {import('@playwright/test').Page} page
 * @param {boolean} pointer
 */
async function iosLayout(page, pointer) {
    const layout = {};
    for (const selector of ['#top-bar', '#top-settings-holder', '#sheld']) {
        layout[selector] = await rect(page, selector);
    }
    for (const [icon, drawer] of IOS_DRAWERS) {
        if (pointer) {
            layout[drawer] = await openByIcon(page, icon, drawer);
            await closeByIcon(page, icon, drawer);
            continue;
        }
        await page.locator(icon).evaluate(el => el.click());
        await expect(page.locator(drawer)).toHaveClass(/openDrawer/);
        layout[drawer] = await openedRect(page, drawer);
        await page.locator(icon).evaluate(el => el.click());
        await expect(page.locator(drawer)).toBeHidden();
    }
    return layout;
}

function expectSameLayout(actual, expected) {
    expect(Object.keys(actual)).toEqual(Object.keys(expected));
    for (const [selector, r] of Object.entries(expected)) {
        for (const key of /** @type {const} */ (['top', 'bottom', 'left', 'width', 'height'])) {
            expect(actual[selector][key], `${selector} ${key}`).toBeCloseTo(r[key], 1);
        }
    }
}

const IPAD_VIEWPORT = { width: 1180, height: 820 };

// What a browser tab outside iOS lays out: past the rail along the left edge (desktop) or above it along the bottom edge
// (mobile), as wide or tall as the bar
const IOS_BEFORE = {
    desktopTop: {
        '#top-bar': { top: 0, bottom: 34.5, left: 35, width: 1145, height: 34.5 },
        '#top-settings-holder': { top: 0, bottom: 35, left: 321.25, width: 572.5, height: 35 },
        '#sheld': { top: 35, bottom: 819, left: 35, width: 1145, height: 784 },
    },
    mobileTop: {
        '#top-bar': { top: 0, bottom: 34.5, left: 0, width: 412, height: 34.5 },
        '#top-settings-holder': { top: 0, bottom: 35, left: 0, width: 412, height: 35 },
        '#sheld': { top: 35, bottom: 879, left: 0, width: 412, height: 844 },
        '#user-settings-block': { top: 36, bottom: 846, left: 2.5, width: 407, height: 810 },
        '#left-nav-panel': { top: 35, bottom: 845, left: 0, width: 412, height: 810 },
        '#char-info-panel': { top: 71, bottom: 881, left: 0, width: 412, height: 810 },
        '#right-nav-panel': { top: 35, bottom: 880, left: 0, width: 412, height: 845 },
    },
    mobileBottom: {
        '#top-bar': { top: 845.5, bottom: 880, left: 0, width: 412, height: 34.5 },
        '#top-settings-holder': { top: 845, bottom: 880, left: 0, width: 412, height: 35 },
        '#sheld': { top: 0, bottom: 845, left: 0, width: 412, height: 845 },
        '#user-settings-block': { top: 0, bottom: 811, left: 2.5, width: 407, height: 811 },
        '#left-nav-panel': { top: 0, bottom: 811, left: 0, width: 412, height: 811 },
        '#char-info-panel': { top: 0, bottom: 811, left: 0, width: 412, height: 811 },
        '#right-nav-panel': { top: 0, bottom: 845, left: 0, width: 412, height: 845 },
    },
};

/**
 * @param {Record<string, { top: number, bottom: number, left: number, width: number, height: number }>} layout
 * @param {'top'|'bottom'|'left'|'right'} position
 */
function expectClearOfBar(layout, position) {
    const bar = layout['#top-settings-holder'];
    for (const selector of ['#sheld', ...IOS_DRAWERS.map(([, drawer]) => drawer)]) {
        const r = layout[selector];
        const beside = r.left + r.width <= bar.left + 0.5 || r.left >= bar.left + bar.width - 0.5;
        expect(r.height, selector).toBeGreaterThan(0);
        if (position === 'top') {
            if (!beside) expect(r.top, selector).toBeGreaterThanOrEqual(bar.bottom - 0.5);
        } else {
            expect(r.top, selector).toBeCloseTo(0, 1);
        }
        expect(r.left, selector).toBeGreaterThanOrEqual(0);
        expect(r.left + r.width, selector).toBeLessThanOrEqual(IPAD_VIEWPORT.width + 0.5);
        expect(r.bottom, selector).toBeLessThanOrEqual(IPAD_VIEWPORT.height + 0.5);
        if (position === 'bottom' && !beside) expect(r.bottom, selector).toBeLessThanOrEqual(bar.top + 0.5);
        if (position === 'left') expect(r.left, selector).toBeGreaterThanOrEqual(bar.left + bar.width - 0.5);
        if (position === 'right') expect(r.left + r.width, selector).toBeLessThanOrEqual(bar.left + 0.5);
    }
}

test.describe('Drawer bar position, iOS, desktop layout', () => {
    test.use({ viewport: IPAD_VIEWPORT });

    test.beforeEach(async ({ page }) => {
        await forceIosCss(page);
    });

    test.beforeEach(testSetup.awaitST);

    test.beforeEach(async ({ page }) => {
        await awaitAppReady(page);
        expect(await iosCssApplies(page)).toBe(true);
    });

    test('places panels clear of the top bar as outside iOS', async ({ page }) => {
        const onIos = await iosLayout(page, true);
        const drawers = IOS_DRAWERS.map(([, drawer]) => drawer);
        const pick = (layout, selectors) => Object.fromEntries(selectors.map(selector => [selector, layout[selector]]));
        expectSameLayout(pick(onIos, Object.keys(IOS_BEFORE.desktopTop)), IOS_BEFORE.desktopTop);
        expectClearOfBar(onIos, 'top');

        await page.unroute(MOBILE_STYLES);
        await reloadST(page);
        expect(await iosCssApplies(page)).toBe(false);
        expectSameLayout(pick(onIos, drawers), pick(await iosLayout(page, true), drawers));
    });

    for (const position of /** @type {const} */ (['bottom', 'left', 'right'])) {
        test(`lays out the ${position} bar as outside iOS`, async ({ page }) => {
            await setDrawerBarPosition(page, position);
            const onIos = await iosLayout(page, true);
            expectClearOfBar(onIos, position);

            await page.unroute(MOBILE_STYLES);
            await reloadST(page);
            expect(await iosCssApplies(page)).toBe(false);
            expectSameLayout(onIos, await iosLayout(page, true));
        });
    }

    test('clears the home indicator with the top, left and right bar in a home-screen app', async ({ page }) => {
        for (const position of /** @type {const} */ (['top', 'left', 'right'])) {
            await setDrawerBarPosition(page, position);
            const inTab = await barLayout(page);
            await setPwa(page, true);
            const inApp = await barLayout(page);
            for (const key of /** @type {const} */ (['bar', 'holder', 'sheld'])) {
                expectSameRect(inApp[key], inTab[key]);
            }
            expect(inApp.sheldPaddingBottom).toBe('15px');
            await setPwa(page, false);
        }
    });

    test('lifts the bottom bar clear of the home indicator in a home-screen app', async ({ page }) => {
        await setDrawerBarPosition(page, 'bottom');
        const inTab = await barLayout(page);
        await setPwa(page, true);
        const { bar, holder, sheld, sheldPaddingBottom } = await barLayout(page);
        expect(bar.bottom).toBeCloseTo(IPAD_VIEWPORT.height, 1);
        expect(bar.height).toBeCloseTo(inTab.bar.height + 15, 1);
        expect(holder.bottom).toBeCloseTo(IPAD_VIEWPORT.height - 15, 1);
        expect(holder.left).toBeCloseTo(inTab.holder.left, 1);
        expect(holder.width).toBeCloseTo(inTab.holder.width, 1);
        expect(sheld.top).toBeCloseTo(0, 1);
        expect(sheld.bottom).toBeCloseTo(holder.top - 1, 1);
        expect(sheldPaddingBottom).toBe('0px');
        const drawer = await openByIcon(page, '#user-settings-button .drawer-icon', '#user-settings-block');
        expect(drawer.top).toBeCloseTo(0, 1);
        expect(drawer.bottom).toBeLessThanOrEqual(holder.top + 0.5);
        await closeByIcon(page, '#user-settings-button .drawer-icon', '#user-settings-block');
    });

});

test.describe('Drawer bar position, iOS, mobile layout', () => {
    test.use({ viewport: MOBILE_VIEWPORT });

    test.beforeEach(async ({ page }) => {
        await forceIosCss(page);
    });

    test.beforeEach(testSetup.awaitST);

    test.beforeEach(async ({ page }) => {
        await awaitAppReady(page);
        expect(await iosCssApplies(page)).toBe(true);
    });

    for (const [mobilePosition, before] of /** @type {const} */ ([['top', IOS_BEFORE.mobileTop], ['bottom', IOS_BEFORE.mobileBottom]])) {
        test(`keeps the mobile ${mobilePosition} layout whatever the desktop position`, async ({ page }) => {
            await setDrawerBarMobilePosition(page, mobilePosition);
            for (const position of ['top', 'bottom', 'left', 'right']) {
                await setDrawerBarPosition(page, position);
                await test.step(position, async () => {
                    expectSameLayout(await iosLayout(page, false), before);
                });
            }
        });
    }
});
