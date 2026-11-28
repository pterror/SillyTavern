import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer, setStackedDrawers } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function openCharacterWithTags(page) {
    const name = `TagsDrawerOverlayTest-${Date.now()}`;
    await openCharacterManagementDrawer(page);
    await page.locator('#rm_button_create').click();
    await page.locator('#character_name_pole').fill(name);
    await page.locator('#create_button_label').click();
    await page.waitForFunction(n => window['stTest'].context().name2 === n, name);
    await page.waitForFunction(n => window['stTest'].context().name2 === n, name);
    await expect(page.locator('#char-info-panel')).toHaveClass(/openDrawer/);
    await page.locator('#tagInput').waitFor({ state: 'visible', timeout: 10000 });

    const tags = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta'];
    for (const tag of tags) {
        await page.locator('#tagInput').fill('');
        await page.locator('#tagInput').pressSequentially(tag);
        await page.locator('.st-autocomplete-menu [role="option"]', { hasText: new RegExp(`^\\s*${tag}\\s*$`) }).first().click();
    }
    await page.locator('#tagInput').fill('');
    await page.locator('#tagInput').blur();
    await expect(page.locator('#tags_div_preview .tag')).toHaveCount(tags.length);
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function deleteOpenCharacter(page) {
    await page.locator('#tagInput').blur();
    await page.locator('#delete_button').click();
    const confirmButton = page.locator('.popup-button-ok');
    await confirmButton.first().waitFor({ state: 'visible', timeout: 5000 });
    await confirmButton.first().click();
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function measure(page) {
    return page.evaluate(() => {
        const top = (/** @type {string} */ selector) => document.querySelector(selector).getBoundingClientRect().top;
        return {
            previewTop: top('#tags_div_preview'),
            panelTop: top('#tags_div > .inline-drawer-content'),
            below: ['#creatorInfoWrapper', '#description_textarea'].map(top),
        };
    });
}

/**
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<boolean>}
 */
async function underlayHitUnderPanel(page) {
    return page.evaluate(() => {
        const panel = /** @type {HTMLElement} */ (document.querySelector('#tags_div > .inline-drawer-content'));
        const under = document.getElementById('creatorInfoWrapper');
        const p = panel.getBoundingClientRect();
        const u = under.getBoundingClientRect();
        const x = (Math.max(p.left, u.left) + Math.min(p.right, u.right)) / 2;
        const y = (Math.max(p.top, u.top) + Math.min(p.bottom, u.bottom)) / 2;
        const layers = [panel, ...panel.querySelectorAll('*')].map(el => /** @type {HTMLElement} */ (el));
        layers.forEach(el => el.style.pointerEvents = 'none');
        const hit = document.elementFromPoint(x, y);
        layers.forEach(el => el.style.pointerEvents = '');
        return under.contains(hit);
    });
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function panelSettled(page) {
    await expect.poll(() => page.evaluate(() => document.querySelector('#tags_div > .inline-drawer-content').getAnimations().length)).toBe(0);
}

test.describe('tags drawer overlay', () => {
    test.beforeEach(testSetup.awaitST);
    test.beforeEach(async ({ page }) => setStackedDrawers(page, true));

    test('expands from the collapsed row without reflow', async ({ page }) => {
        await openCharacterWithTags(page);
        try {
            const collapsed = await measure(page);
            await expect.poll(() => underlayHitUnderPanel(page)).toBe(true);

            await page.locator('#tags_div .inline-drawer-icon').click();
            await expect(page.locator('#tags_div .inline-drawer-icon')).toHaveClass(/\bup\b/);
            await panelSettled(page);

            const expanded = await measure(page);
            expect(collapsed.previewTop).toBeGreaterThan(0);
            expect(Math.abs(expanded.panelTop - collapsed.previewTop)).toBeLessThan(0.5);
            expect(expanded.below).toEqual(collapsed.below);
            expect(await underlayHitUnderPanel(page)).toBe(false);

            await page.locator('#tags_div .inline-drawer-icon').click();
            await expect(page.locator('#tags_div .inline-drawer-icon')).toHaveClass(/\bdown\b/);
            await panelSettled(page);

            expect((await measure(page)).below).toEqual(collapsed.below);
            await expect.poll(() => underlayHitUnderPanel(page)).toBe(true);
        } finally {
            await deleteOpenCharacter(page);
        }
    });

    test('clips what lies underneath through the expand/collapse transition', async ({ page }) => {
        await openCharacterWithTags(page);
        try {
            await page.evaluate(() => {
                document.documentElement.style.setProperty('--animation-duration', '400ms');
                document.documentElement.style.setProperty('--SmartThemeBlurTintColor', 'rgba(23, 30, 33, 0.01)');
            });

            const sampleTransition = () => page.evaluate(() => new Promise(resolve => {
                const panel = /** @type {HTMLElement} */ (document.querySelector('#tags_div > .inline-drawer-content'));
                const under = document.getElementById('creatorInfoWrapper');
                const samples = [];
                const start = performance.now();
                const step = () => {
                    const p = panel.getBoundingClientRect();
                    const clip = /inset\(([^)]*)\)/.exec(getComputedStyle(panel).clipPath)[1].split(/\s+/);
                    const bottomInset = clip[2] ?? clip[0];
                    const inset = bottomInset.endsWith('%') ? parseFloat(bottomInset) / 100 * p.height : parseFloat(bottomInset);
                    const visibleBottom = p.bottom - inset;
                    const hole = /evenodd,(?:[^,]*,){5}([^,]*),(?:[^,]*,){1}([^,]*),/.exec(under.style.clipPath);
                    const holeBottom = hole ? under.getBoundingClientRect().top + parseFloat(hole[2].trim().split(/\s+/)[1]) : null;
                    const u = under.getBoundingClientRect();
                    samples.push({ expectedHoleBottom: Math.min(visibleBottom, u.bottom), holeBottom, covering: visibleBottom > u.top + 1, visibleBottom });
                    if (performance.now() - start < 600) {
                        requestAnimationFrame(step);
                    } else {
                        resolve(samples);
                    }
                };
                requestAnimationFrame(step);
            }));

            await page.locator('#tags_div .inline-drawer-icon').click();
            const opening = await sampleTransition();
            await page.locator('#tags_div .inline-drawer-icon').click();
            const closing = await sampleTransition();

            for (const samples of [opening, closing]) {
                const covering = samples.filter(s => s.covering);
                expect(new Set(covering.map(s => Math.round(s.visibleBottom))).size).toBeGreaterThan(2);
                for (const s of covering) {
                    expect(s.holeBottom).not.toBeNull();
                    expect(Math.abs(s.holeBottom - s.expectedHoleBottom)).toBeLessThan(1);
                }
            }
            expect(closing.at(-1).holeBottom).toBeNull();
        } finally {
            await deleteOpenCharacter(page);
        }
    });
});

test.describe('tags drawer overlay with stacked drawers off', () => {
    test.beforeEach(testSetup.awaitST);
    test.beforeEach(async ({ page }) => setStackedDrawers(page, false));

    test('clips nothing until stacked drawers is turned on', async ({ page }) => {
        await openCharacterWithTags(page);
        try {
            await page.locator('#tags_div .inline-drawer-icon').click();
            await expect(page.locator('#tags_div .inline-drawer-icon')).toHaveClass(/\bup\b/);
            await panelSettled(page);
            await expect.poll(() => underlayHitUnderPanel(page)).toBe(true);
            await expect(page.locator('#creatorInfoWrapper')).not.toHaveAttribute('style', /clip-path/);

            await setStackedDrawers(page, true);
            expect(await underlayHitUnderPanel(page)).toBe(false);

            await setStackedDrawers(page, false);
            await expect.poll(() => underlayHitUnderPanel(page)).toBe(true);
            await expect(page.locator('#creatorInfoWrapper')).not.toHaveAttribute('style', /clip-path/);
        } finally {
            await deleteOpenCharacter(page);
        }
    });
});

/**
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<boolean | null>}
 */
async function rowCutUnderSuggestions(page) {
    return page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(resolve));
        const menu = [...document.querySelectorAll('.st-autocomplete-menu')].find(el => getComputedStyle(el).display !== 'none');
        const under = document.getElementById('char-info-panel');
        const m = menu.getBoundingClientRect();
        const u = under.getBoundingClientRect();
        const expected = [
            Math.max(m.left, u.left) - u.left,
            Math.max(m.top, u.top) - u.top,
            Math.min(m.right, u.right) - u.left,
            Math.min(m.bottom, u.bottom) - u.top,
        ];
        if (expected[2] <= expected[0] || expected[3] <= expected[1]) {
            throw new Error('the suggestion list does not cover character info');
        }
        const clip = under.style.clipPath;
        if (!clip) {
            return false;
        }
        const points = clip.replace(/^polygon\(evenodd,\s*/, '').replace(/\)$/, '').split(',').slice(5)
            .map(p => p.trim().split(/\s+/).map(parseFloat));
        const holes = [];
        let group = [];
        for (const [x, y] of points) {
            if (x === 0 && y === 0) {
                if (group.length >= 4) holes.push([Math.min(...group.map(p => p[0])), Math.min(...group.map(p => p[1])), Math.max(...group.map(p => p[0])), Math.max(...group.map(p => p[1]))]);
                group = [];
            } else {
                group.push([x, y]);
            }
        }
        return holes.some(hole => hole.every((v, n) => Math.abs(v - expected[n]) < 1)) ? true : null;
    });
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function openSuggestions(page) {
    await page.locator('#tagInput').fill('');
    await page.locator('#tagInput').blur();
    await page.locator('#tagInput').focus();
    await expect(page.locator('.st-autocomplete-menu [role="option"]').first()).toBeVisible();
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function closeSuggestions(page) {
    if (await page.locator('.st-autocomplete-menu').isVisible()) await page.locator('#tagInput').press('Escape');
}

test.describe('tag suggestion list overlay', () => {
    test.beforeEach(testSetup.awaitST);
    test.afterEach(async ({ page }) => setStackedDrawers(page, false));

    test('cuts the open list out of character info with stacked drawers on', async ({ page }) => {
        await setStackedDrawers(page, true);
        await openCharacterWithTags(page);
        try {
            await openSuggestions(page);
            expect(await rowCutUnderSuggestions(page)).toBe(true);

            await closeSuggestions(page);
            await expect(page.locator('.st-autocomplete-menu [role="option"]').first()).toBeHidden();
            await expect(page.locator('#char-info-panel')).toHaveClass(/openDrawer/);
            await expect.poll(() => page.locator('#char-info-panel').evaluate(el => el.style.clipPath)).toBe('');
        } finally {
            await deleteOpenCharacter(page);
        }
    });

    test('cuts nothing once choosing tags has taken the list off the page', async ({ page }) => {
        await setStackedDrawers(page, true);
        await openCharacterWithTags(page);
        await expect(page.locator('.st-autocomplete-menu')).toHaveCount(0);
        await expect.poll(() => page.locator('#char-info-panel').evaluate(el => el.style.clipPath)).toBe('');
    });

    test('keeps the list as wide as the field, as tall as its rows, and still between keystrokes', async ({ page }) => {
        await openCharacterWithTags(page);
        try {
            await openSuggestions(page);
            /** @type {{ width: number, left: number, height: number }[]} */
            const settled = [];
            for (const key of ['', 'e', 't', 'a', 'x']) {
                if (key) await page.locator('#tagInput').press(key);
                await expect(page.locator('.st-autocomplete-menu [role="status"], .st-autocomplete-menu [role="option"]').first()).toBeVisible();
                const frames = await page.evaluate(async () => {
                    const menu = document.querySelector('.st-autocomplete-menu');
                    /** @type {string[]} */
                    const seen = [];
                    for (let frame = 0; frame < 30; frame++) {
                        await new Promise(resolve => requestAnimationFrame(resolve));
                        const box = menu.getBoundingClientRect();
                        seen.push(JSON.stringify({ width: box.width, left: box.left, height: box.height }));
                    }
                    return seen;
                });
                expect(new Set(frames.slice(1)).size).toBe(1);
                settled.push(JSON.parse(frames[frames.length - 1]));
            }
            expect(new Set(settled.map(box => `${box.width}@${box.left}`)).size).toBe(1);
            expect(settled[settled.length - 1].height).toBeLessThan(settled[0].height);
        } finally {
            await closeSuggestions(page);
            await deleteOpenCharacter(page);
        }
    });

    test('clips nothing with stacked drawers off', async ({ page }) => {
        await setStackedDrawers(page, false);
        await openCharacterWithTags(page);
        try {
            await openSuggestions(page);
            expect(await rowCutUnderSuggestions(page)).toBe(false);

            await setStackedDrawers(page, true);
            await openSuggestions(page);
            expect(await rowCutUnderSuggestions(page)).toBe(true);

            await setStackedDrawers(page, false);
            await openSuggestions(page);
            expect(await rowCutUnderSuggestions(page)).toBe(false);
        } finally {
            await closeSuggestions(page);
            await deleteOpenCharacter(page);
        }
    });
});
