import { test, expect } from './fixtures.js';
import { testSetup, openInfoTab } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

const FIELD = 'description_textarea';
const IMAGE_DELAY = 400;

/** @param {import('@playwright/test').Page} page */
async function awaitAppReady(page) {
    await page.evaluate(() => new Promise((resolve) => {
        // @ts-ignore
        const ctx = stTest.context();
        ctx.eventSource.once(ctx.eventTypes.APP_READY, resolve);
    }));
}

/**
 * Images that load after a delay, every third one failing; a failed one is asked for again when drawn again
 * @param {import('@playwright/test').Page} page
 */
async function routeImages(page) {
    await page.route('**/anchor-img-*.png', async (route) => {
        const k = Number(route.request().url().match(/anchor-img-(\d+)/)[1]);
        await new Promise(resolve => setTimeout(resolve, IMAGE_DELAY));
        if (k % 3 === 2) return route.fulfill({ status: 404, body: '' });
        await route.fulfill({
            status: 200,
            contentType: 'image/svg+xml',
            body: `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="${150 + (k * 53) % 200}"><rect width="300" height="400" fill="red"/></svg>`,
        });
    });
}

/**
 * Paragraphs with an image before every second one. Line breaks are CRLF, as a card stores them.
 * @param {(i: number) => string} [paragraph]
 * @returns {string}
 */
function description(paragraph = i => `Paragraph ${i} ${'lorem ipsum '.repeat(20)}`) {
    const parts = [];
    for (let i = 0; i < 30; i++) {
        if (i % 2 === 0) parts.push(`![img](/anchor-img-${i}.png)`);
        parts.push(paragraph(i));
    }
    return parts.join('\r\n\r\n');
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} text
 * @param {{ settled?: boolean }} [options] settled: wait for its images to load or fail
 */
async function openDescription(page, text, { settled = true } = {}) {
    const avatar = await page.evaluate(async (text) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders({ omitContentType: true });
        const form = new FormData();
        form.set('ch_name', 'Anchor');
        form.set('first_mes', 'hi');
        form.set('description', text);
        const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return response.text();
    }, text);
    await page.locator('#charInfoDrawerIcon').click();
    await page.evaluate(async (avatar) => {
        // @ts-ignore
        await stTest.context().getCharacters();
        const { selectCharacterByAvatar } = await import('/script.js');
        await selectCharacterByAvatar(avatar);
    }, avatar);
    await expect(page.locator('#avatar_url_pole')).toHaveValue(avatar, { timeout: 10000 });
    await openInfoTab(page, 'description');
    const preview = page.locator(`.field_preview[data-for="${FIELD}"]`);
    await expect(preview).toContainText('Paragraph 29');
    if (settled) await expect.poll(() => preview.evaluate(el => [...el.querySelectorAll('img')].every(img => img.complete))).toBe(true);
}

/**
 * Scrolls the form so a paragraph's first line is a little below the view's top edge, and starts recording where that
 * line is on screen, relative to the form, as each frame is painted: measured by a size observer made in the frame, which
 * runs after the page's own size observers, the last that may move it before the frame is painted
 * @param {import('@playwright/test').Page} page
 * @param {number} index
 */
async function readFrom(page, index) {
    const form = await page.locator('#form_create').boundingBox();
    await page.mouse.move(form.x + form.width / 2, form.y + form.height / 2);
    await page.mouse.wheel(0, 2000);
    await page.waitForTimeout(300);
    await page.evaluate(({ id, index }) => {
        const form = /** @type {HTMLElement} */ (document.getElementById('form_create'));
        const line = () => [...document.querySelectorAll(`.field_preview[data-for="${id}"] p`)]
            .find(p => p.textContent.startsWith(`Paragraph ${index} `));
        form.scrollTop += line().getBoundingClientRect().top - form.getBoundingClientRect().top - 40;
        const measure = () => {
            const p = line();
            return p ? Math.round(p.getBoundingClientRect().top - form.getBoundingClientRect().top) : NaN;
        };
        /** @type {number[]} */
        const tops = window['__tops'] = [];
        const preview = /** @type {Element} */ (form.querySelector(`.field_preview[data-for="${id}"]`));
        /** @type {ResizeObserver | null} */
        let last = null;
        const sample = () => {
            last?.disconnect();
            last = new ResizeObserver(() => { tops.push(measure()); });
            last.observe(preview);
            requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
    }, { id: FIELD, index });
    await page.waitForTimeout(100);
}

/**
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<number[]>} where the line was in each frame since `readFrom`
 */
const recordedTops = page => page.evaluate(() => window['__tops']);

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} value
 */
async function setDescription(page, value) {
    await page.evaluate(async ({ id, value }) => {
        const { setFieldValue } = await import('/scripts/character-field-editor.js');
        setFieldValue(id, value);
    }, { id: FIELD, value });
}

test.describe('the view of a character\'s fields', () => {
    test.beforeEach(async ({ page }) => {
        await testSetup.awaitST({ page });
        await awaitAppReady(page);
        await page.setViewportSize({ width: 1400, height: 900 });
        await routeImages(page);
    });

    test('keeps what is in view in place as images above it load and fail', async ({ page }) => {
        let release = () => {};
        const held = new Promise(resolve => { release = () => resolve(undefined); });
        await page.route('**/anchor-img-*.png', async (route) => { await held; await route.fallback(); });
        await openDescription(page, description(), { settled: false });
        const images = page.locator(`.field_preview[data-for="${FIELD}"] img`);
        expect(await images.evaluateAll(imgs => imgs.every(img => !img.complete))).toBe(true);
        await readFrom(page, 25);
        release();
        await expect.poll(() => images.evaluateAll(imgs => imgs.every(img => img.complete))).toBe(true);
        await page.waitForTimeout(300);
        const tops = await recordedTops(page);
        expect(new Set(tops), JSON.stringify(tops)).toEqual(new Set([tops[0]]));
    });

    test('keeps what is in view in place when the text above it changes', async ({ page }) => {
        await openDescription(page, description());
        await readFrom(page, 24);
        await setDescription(page, description(i => i === 3
            ? `Paragraph 3 ${'grown '.repeat(200)}`
            : `Paragraph ${i} ${'lorem ipsum '.repeat(20)}`));
        await expect(page.locator(`.field_preview[data-for="${FIELD}"]`)).toContainText('grown grown');
        await page.waitForTimeout(IMAGE_DELAY + 500);
        const tops = await recordedTops(page);
        expect(new Set(tops), JSON.stringify(tops)).toEqual(new Set([tops[0]]));
    });

    test('draws a changed text in place, keeping what did not change', async ({ page }) => {
        const text = description();
        await openDescription(page, text);
        const preview = page.locator(`.field_preview[data-for="${FIELD}"]`);
        await preview.evaluate((el) => {
            for (const node of el.querySelectorAll('img, p')) node['__drawn'] = true;
            window['__rawText'] = false;
            new MutationObserver(() => {
                const host = el.firstElementChild;
                if (host && [...host.childNodes].some(node => node.nodeType === Node.TEXT_NODE)) window['__rawText'] = true;
            }).observe(el, { childList: true, subtree: true, characterData: true });
        });
        await setDescription(page, `${text}\r\n\r\nAdded {{user}} at the end.`);
        await expect(preview).toContainText('Added');
        const drawn = await preview.evaluate(el => ({
            raw: window['__rawText'],
            keptImages: [...el.querySelectorAll('img')].filter(img => img['__drawn']).length,
            images: el.querySelectorAll('img').length,
            keptParagraphs: [...el.querySelectorAll('p')].filter(p => p['__drawn'] && p.textContent.startsWith('Paragraph')).length,
        }));
        expect(drawn).toEqual({ raw: false, keptImages: 15, images: 15, keptParagraphs: 29 });
    });
});
