import { test, expect } from './fixtures.js';
import { testSetup, charactersButton, openCharactersPage } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}
if (process.env.PLAYWRIGHT_BASIC_AUTH_USER) {
    test.use({
        httpCredentials: {
            username: process.env.PLAYWRIGHT_BASIC_AUTH_USER,
            password: process.env.PLAYWRIGHT_BASIC_AUTH_PASS ?? '',
        },
    });
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function respondWithUnknownTokenizer(page) {
    const tokenizer = {
        id: 0,
        name: 'None / Estimated',
        basis: 'unknown',
        key: 'e2e-unknown-model',
        messages: { unknownModel: 'This model has no known tokenizer.' },
    };
    await page.route('**/api/tokenizers/current/tokenizer', route => route.fulfill({ json: { tokenizer } }));
    await page.route('**/api/tokenizers/current/count', (route) => {
        const body = route.request().postDataJSON();
        if (Array.isArray(body?.texts)) {
            return route.fulfill({ json: { counts: body.texts.map(text => Math.ceil(text.length / 3.35) + (body.padding ?? 0)), tokenizer } });
        }
        return route.fulfill({ json: { count: 7, tokenizer } });
    });
    await page.route('**/api/generation/prompt', async (route) => {
        const itemization = await (await route.fetch()).json();
        return route.fulfill({ json: { ...itemization, itemization: { ...itemization.itemization, tokenizer } } });
    });
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function openPromptManagerWithCounts(page) {
    const name = 'PromptManagerCountBasis';
    await openCharactersPage(page);
    await charactersButton(page, 'create').click();
    await page.locator('#character_name_pole').fill(name);
    await page.locator('#create_button').evaluate(el => el.click());
    await page.waitForFunction(n => window['stTest'].context().name2 === n, name);

    await page.locator('#leftNavDrawerIcon').click();
    await page.selectOption('#main_api', 'openai', { force: true });
    await expect(page.locator('#completion_prompt_manager_list li[data-pm-identifier="main"] .prompt_manager_prompt_tokens'))
        .toHaveAttribute('data-pm-tokens', /^\d+$/, { timeout: 15000 });
}

test.describe('prompt manager per-prompt count basis', () => {
    test.beforeEach(async ({ page }) => {
        await respondWithUnknownTokenizer(page);
        await testSetup.awaitST({ page });
    });

    test('aligns the tokens column with the header', async ({ page }) => {
        await openPromptManagerWithCounts(page);

        const header = page.locator('#completion_prompt_manager_list li.completion_prompt_manager_list_head .prompt_manager_prompt_tokens');
        const headerBox = await header.boundingBox();
        const counted = page.locator('#completion_prompt_manager_list li[data-pm-identifier="main"] .prompt_manager_prompt_tokens_wrapper');
        const countedBox = await counted.boundingBox();
        const empty = page.locator('#completion_prompt_manager_list li .prompt_manager_prompt_tokens[data-pm-tokens="-"]').first();
        const emptyBox = await empty.boundingBox();
        expect(Math.abs((countedBox.x + countedBox.width) - (headerBox.x + headerBox.width))).toBeLessThanOrEqual(1.5);
        expect(Math.abs((emptyBox.x + emptyBox.width) - (headerBox.x + headerBox.width))).toBeLessThanOrEqual(1.5);

        const styles = await page.evaluate(() => {
            const row = document.querySelector('#completion_prompt_manager_list li[data-pm-identifier="main"]');
            const real = row.querySelector('.prompt_manager_prompt_tokens > span');
            const upstreamTokens = row.querySelector('.prompt_manager_prompt_tokens').cloneNode(true);
            const upstream = upstreamTokens.querySelector('span');
            row.appendChild(upstreamTokens);
            const read = (el) => {
                const style = getComputedStyle(el);
                const box = el.getBoundingClientRect();
                return {
                    width: box.width,
                    height: box.height,
                    opacity: style.opacity,
                    marginLeft: style.marginLeft,
                    filter: style.filter,
                    cursor: style.cursor,
                    display: style.display,
                };
            };
            const result = { empty: [read(real), read(upstream)] };
            const warningClass = 'fa-solid tooltip fa-triangle-exclamation text_warning';
            real.className = warningClass;
            upstream.className = warningClass;
            result.warning = [read(real), read(upstream)];
            upstreamTokens.remove();
            return result;
        });
        expect(styles.empty[0]).toEqual(styles.empty[1]);
        expect(styles.warning[0]).toEqual(styles.warning[1]);
    });
});
