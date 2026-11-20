import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

async function showEditor(page) {
    if (!await page.locator('#groupControlsToggle').isVisible()) await page.locator('#charInfoDrawerIcon').click();
    if (!await page.locator('#rm_group_chat_name').isVisible()) await page.locator('#groupControlsToggle').click();
    await expect(page.locator('#rm_group_chat_name')).toBeVisible();
}

async function showMembers(page) {
    if (!await page.locator('#rm_group_members').isVisible()) await page.locator('#groupCurrentMemberListToggle').click();
}

async function showCandidates(page) {
    if (!await page.locator('#rm_group_add_members').isVisible()) await page.locator('#groupAddMemberListToggle').click();
}

async function createAndOpen(page, members = ['default_Seraphina.png']) {
    return page.evaluate(async members => {
        const response = await fetch('/api/groups/create', { method: 'POST', headers: window['stTest'].context().getRequestHeaders(), body: JSON.stringify({ name: 'Solid editor', members }) });
        if (!response.ok) throw new Error(`create: ${response.status}`);
        const id = String((await response.json()).id);
        await (await import('/scripts/group-chats.js')).openGroupById(id);
        return id;
    }, members);
}

async function stored(page, id) {
    return page.evaluate(async id => {
        const response = await fetch('/api/groups/batch', { method: 'POST', headers: window['stTest'].context().getRequestHeaders(), body: JSON.stringify({ ids: [id] }) });
        return (await response.json())[0];
    }, id);
}

async function fillTemplate(page, field, value) {
    const box = page.locator(`#rm_group_generation_mode_join_${field} + .text_box`);
    await box.locator('.fa-pencil').click();
    await expect(box.locator('.cm-editor')).toBeVisible();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Control+Shift+Home');
    await page.keyboard.type(value);
    await box.locator('.fa-check').click();
}

test('group settings use shared selectors and survive reopening without disturbing typed names', async ({ page }) => {
    await testSetup.awaitST({ page });
    const id = await createAndOpen(page);
    await showEditor(page);
    await page.locator('#rm_group_allow_self_responses').check();
    await expect(page.locator('select#rm_group_activation_strategy')).toHaveCount(0);
    await page.locator('#rm_group_activation_strategy').click();
    await page.getByRole('option', { name: 'List order', exact: true }).click();
    await page.locator('#rm_group_generation_mode').click();
    await page.getByRole('option', { name: 'Join character cards (include muted)', exact: true }).click();
    await fillTemplate(page, 'prefix', 'Before {{char}}');
    await fillTemplate(page, 'suffix', 'After');
    await expect(page.locator('#rm_group_allow_self_responses')).toHaveCount(0);
    await page.locator('#group_favorite_button').click();
    await page.locator('#rm_group_automode_delay').fill('11');
    await page.locator('#rm_group_chat_name').fill('Edited solid group');
    await expect(page.locator('#rm_group_chat_name')).toBeFocused();
    await expect.poll(() => stored(page, id)).toMatchObject({ name: 'Edited solid group', activation_strategy: 1, generation_mode: 2, generation_mode_join_prefix: 'Before {{char}}', generation_mode_join_suffix: 'After', allow_self_responses: true, auto_mode_delay: 11, fav: true });
    await page.reload();
    await testSetup.awaitST({ page });
    await page.evaluate(async id => (await import('/scripts/group-chats.js')).openGroupById(id), id);
    await showEditor(page);
    await expect(page.locator('#rm_group_chat_name')).toHaveValue('Edited solid group');
    await expect(page.locator('#rm_group_generation_mode')).toHaveText(/Join character cards \(include muted\)/);
    await expect(page.locator('#rm_group_generation_mode_join_prefix')).toHaveValue('Before {{char}}');
    await expect(page.locator('#group_favorite_button')).toHaveAttribute('aria-pressed', 'true');
});

test('new group settings are data-backed and include join templates at creation', async ({ page }) => {
    await testSetup.awaitST({ page });
    await page.evaluate(async () => (await import('/scripts/group-chats.js')).select_group_chats(null, false));
    await showEditor(page);
    const name = `Draft solid group ${Date.now()}`;
    await page.locator('#rm_group_chat_name').fill(name);
    await expect(page.locator('#rm_group_submit')).toBeDisabled();
    await page.locator('#rm_group_generation_mode').click();
    await page.getByRole('option', { name: 'Join character cards (exclude muted)', exact: true }).click();
    await fillTemplate(page, 'prefix', 'Draft prefix');
    await page.locator('#rm_group_allow_self_responses').check();
    await page.locator('#group_favorite_button').click();
    await showCandidates(page);
    await page.locator('#rm_group_add_members [data-action="add"]').first().click();
    await expect(page.locator('#rm_group_submit')).toBeEnabled();
    const saved = page.waitForResponse(response => response.url().endsWith('/api/groups/create') && response.request().method() === 'POST');
    await page.locator('#rm_group_submit').click();
    const group = await (await saved).json();
    expect(await stored(page, String(group.id))).toMatchObject({ name, generation_mode: 1, generation_mode_join_prefix: 'Draft prefix', allow_self_responses: true, fav: true });
});

test('missing members remain until removal succeeds and share state with the member popout', async ({ page }) => {
    await testSetup.awaitST({ page });
    const missing = 'solid-missing-member.png';
    const id = await createAndOpen(page, ['default_Seraphina.png', missing]);
    await showEditor(page);
    await showMembers(page);
    const report = page.locator('#rm_group_missing_members');
    await expect(report).toContainText(missing);
    await page.locator('#groupCurrentMemberPopoutButton').click();
    const popout = page.locator('#groupMemberListPopout');
    await expect(popout).toContainText(missing);
    await page.route('**/api/groups/members', route => route.fulfill({ status: 500, body: 'failed' }));
    await report.getByRole('button', { name: 'Remove from group' }).click();
    await expect(report.getByRole('alert')).toContainText('not saved');
    expect((await stored(page, id)).members).toContain(missing);
    await page.unroute('**/api/groups/members');
    await popout.locator('.missing_group_member button').click();
    await expect(report).toHaveCount(0);
    await expect(popout.locator('.missing_group_member')).toHaveCount(0);
    expect((await stored(page, id)).members).not.toContain(missing);
    await page.locator('#groupMemberListPopoutClose').click();
    await expect(popout).toHaveCount(0);
});
