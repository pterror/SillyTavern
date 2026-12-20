import { expect } from './fixtures.js';

const SORT_LABELS = { manual: 'Your order', alphabetical: 'By name', by_entries: 'Most used first' };

/**
 * The tag manager page's list of tags.
 * @param {import('@playwright/test').Page} page
 */
export function tagList(page) {
    return page.getByRole('listbox', { name: 'Tags', exact: true });
}

/**
 * The listed row of tag `id`, if it is drawn (the list draws the rows in view).
 * @param {import('@playwright/test').Page} page
 * @param {string} id
 */
export function tagRow(page, id) {
    return tagList(page).getByRole('option').filter({ has: page.locator(`[data-item="${id}"]`) });
}

/**
 * Opens the tag manager page from the character list's tag bar.
 * @param {import('@playwright/test').Page} page
 */
export async function openTagManager(page) {
    await page.locator('.rm_tag_filter .manageTags:visible').first().click();
    await expect(tagList(page)).toBeVisible({ timeout: 10000 });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {'manual' | 'alphabetical' | 'by_entries'} mode
 */
export async function chooseTagSort(page, mode) {
    await chooseIn(page, 'Order', SORT_LABELS[mode]);
}

/**
 * Replaces what a kit text field holds, as a person does: select all, then type. (Playwright's fill() selects by
 * script, which the field hears only after the text arrives, so the text goes after the old value.)
 * @param {import('@playwright/test').Locator} field
 * @param {string} value
 */
export async function retype(field, value) {
    await field.click();
    await field.press('ControlOrMeta+a');
    await field.press('Backspace');
    if (value) await field.pressSequentially(value);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} term
 */
export async function searchTags(page, term) {
    const responded = page.waitForResponse(response => new URL(response.url()).pathname === '/api/tags/query'
        && response.request().postDataJSON()?.filter?.contains === term.trim());
    await retype(page.getByRole('searchbox', { name: 'Search tags', exact: true }), term);
    await responded;
    await expect(page.getByRole('status').filter({ hasText: 'Loading tags…' })).toHaveCount(0);
}

/**
 * The ids of every loaded row, in order: scrolls the windowed list through, reading each drawn row's place.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string[]>}
 */
export function listedTagIds(page) {
    return tagList(page).evaluate(async (list) => {
        /** @type {string[]} */
        const ids = [];
        const read = () => {
            for (const option of list.querySelectorAll('[role=option]')) {
                const id = option.querySelector('[data-item]')?.getAttribute('data-item');
                const at = Number(option.getAttribute('aria-posinset')) - 1;
                if (id && at >= 0) ids[at] = id;
            }
        };
        const top = list.scrollTop;
        list.scrollTop = 0;
        for (;;) {
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            read();
            if (list.scrollTop + list.clientHeight >= list.scrollHeight - 1) break;
            list.scrollTop += Math.max(1, list.clientHeight - 32);
        }
        list.scrollTop = top;
        return ids.filter(id => id !== undefined);
    });
}

/**
 * Chooses tag `id` in the list, scrolling it into view, so the detail pane shows it.
 * @param {import('@playwright/test').Page} page
 * @param {string} id
 */
export async function chooseTag(page, id) {
    await expect.poll(async () => {
        if (await tagRow(page, id).count()) return true;
        await tagList(page).evaluate(list => { list.scrollTop += Math.max(1, list.clientHeight - 32); });
        return false;
    }, { timeout: 30000, intervals: [100] }).toBe(true);
    // A click can land as the list redraws (a reload's answer arriving); it is chosen once its row says so.
    await expect(async () => {
        if (await tagRow(page, id).getAttribute('aria-selected', { timeout: 1000 }) !== 'true') await tagRow(page, id).click({ timeout: 1000 });
        await expect(tagRow(page, id)).toHaveAttribute('aria-selected', 'true', { timeout: 1000 });
    }).toPass({ timeout: 30000 });
}

/**
 * The detail pane of the chosen tag: its section, titled by its name.
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
export function tagDetail(page, name) {
    return page.locator('[data-kit=section]').filter({ has: page.getByRole('heading', { name, exact: true }) });
}

/**
 * A tag picker's field: the character drawer's by default.
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} [scope]
 */
export function tagsField(page, scope = page.locator('#tags_div')) {
    return scope.getByRole('combobox', { name: 'Tags', exact: true });
}

/**
 * Types `name` in a tag picker's field and picks it: the tag of that name, or else a new one by that name.
 * @param {import('@playwright/test').Locator} field
 * @param {string} name
 */
export async function pickTag(field, name) {
    await retype(field, name);
    const list = field.page().locator(`[id="${await field.getAttribute('aria-controls')}"]`);
    const wanted = list.getByRole('option', { name, exact: true }).or(list.getByRole('option', { name: `Use “${name}”`, exact: true }));
    await expect(list).not.toHaveAttribute('aria-busy', 'true', { timeout: 30000 });
    // By keyboard: the list redraws as search answers arrive, which a pointer can land between.
    await expect(async () => {
        const active = await wanted.first().getAttribute('aria-selected', { timeout: 1000 }) === 'true';
        if (!active) await field.press('ArrowDown');
        expect(active).toBe(true);
    }).toPass({ timeout: 30000 });
    await field.press('Enter');
}

/**
 * An assigned tag in a tag picker, by its chip's remove button.
 * @param {import('@playwright/test').Locator} scope
 * @param {string} name
 */
export function assignedTag(scope, name) {
    return scope.getByRole('button', { name: `Remove ${name}`, exact: true });
}

/**
 * Chooses `label` in the kit select named `name`.
 * @param {import('@playwright/test').Locator | import('@playwright/test').Page} scope
 * @param {string} name
 * @param {string} label
 */
export async function chooseIn(scope, name, label) {
    const field = scope.getByRole('combobox', { name, exact: true });
    await field.click({ timeout: 10000 });
    // An option's name may go on with its help text.
    const list = field.page().locator(`[id="${await field.getAttribute('aria-controls')}"]`);
    await list.getByRole('option').filter({ has: field.page().getByText(label, { exact: true }) }).click({ timeout: 10000 });
}
