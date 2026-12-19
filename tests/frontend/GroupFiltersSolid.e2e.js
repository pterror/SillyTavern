import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

const CANDIDATE_SEARCH = '[id="group-candidates-character_search_bar"]';
const MEMBER_SEARCH = '[id="group-members-character_search_bar"]';

async function showLists(page) {
    await page.locator('#char-info-panel').evaluate(async element => {
        await window['$'](element).promise();
        await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {})));
    });
    await expect(page.locator('#groupCurrentMemberListToggle')).toBeVisible();
    if (!await page.locator(MEMBER_SEARCH).isVisible()) await page.locator('#groupCurrentMemberListToggle').click();
    if (!await page.locator(CANDIDATE_SEARCH).isVisible()) await page.locator('#groupAddMemberListToggle').click();
}

async function showTags(bar) {
    if (await bar.locator('.showTagList').getAttribute('data-toggle-state') !== 'SELECTED') await bar.locator('.showTagList').click();
}

test('group editor: #rm_group_add_members and #rm_group_members keep separate searches and tag filters; candidate filters persist on reopen', async ({ page }) => {
    await testSetup.awaitST({ page });
    const { id, avatars, tagId, prefix } = await page.evaluate(async () => {
        const headers = window['stTest'].context().getRequestHeaders();
        const post = async (url, body) => {
            const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
            if (!response.ok) throw new Error(`${url}: ${response.status}`);
            return response;
        };
        const prefix = 'GroupFilters';
        const avatars = [];
        for (const suffix of ['Alpha member', 'Beta member', 'Alpha candidate', 'Beta candidate']) {
            const form = new FormData();
            form.set('ch_name', `${prefix} ${suffix}`);
            const response = await fetch('/api/characters/create', { method: 'POST', headers: window['stTest'].context().getRequestHeaders({ omitContentType: true }), body: form });
            if (!response.ok) throw new Error(`create: ${response.status}`);
            avatars.push(await response.text());
        }
        const tagId = 'group-filter';
        await post('/api/tags/create', { tag: { id: tagId, name: 'Group filter tag', folder_type: 'NONE', is_hidden_on_character_card: true } });
        for (const avatar of [avatars[0], avatars[2]]) {
            await post('/api/tags/assign', { id: avatar, tagId });
            await post('/api/characters/fav', { avatar, fav: true });
        }
        const id = String((await (await post('/api/groups/create', { name: prefix, members: avatars.slice(0, 2) })).json()).id);
        const { onTagsChanged } = await import('/scripts/tags.js');
        onTagsChanged();
        const { openGroupById } = await import('/scripts/group-chats.js');
        await openGroupById(id);
        return { id, avatars, tagId, prefix };
    });
    await showLists(page);
    const candidates = page.locator('#rm_group_add_members');
    const members = page.locator('#rm_group_members');
    const candidateFilters = page.locator('#rm_group_add_members_header');
    const memberFilters = page.locator('#rm_group_members_header');
    for (const bar of [candidateFilters, memberFilters]) await showTags(bar);
    await page.getByRole('searchbox', { name: 'Search characters to add', exact: true }).fill(prefix);
    await page.getByRole('searchbox', { name: 'Search group members', exact: true }).fill(prefix);
    await expect(candidates.locator('.group_member')).toHaveCount(2);
    await expect(members.locator('.group_member')).toHaveCount(2);
    const candidateTag = candidateFilters.locator(`.rm_tag_filter [data-tag-id="${tagId}"]`);
    const memberTag = memberFilters.locator(`.rm_tag_filter [data-tag-id="${tagId}"]`);
    await expect(candidateTag).toBeVisible();
    await expect(memberTag).toBeVisible();
    await expect(candidateTag).toHaveAttribute('id', `group-candidates-${tagId}`);
    await expect(memberTag).toHaveAttribute('id', `group-members-${tagId}`);
    await candidateTag.click();
    await expect(candidateTag).toHaveClass(/selected/);
    await expect(candidates.locator('.group_member')).toHaveCount(1);
    await expect(candidates.locator('.group_member')).toHaveAttribute('data-avatar', avatars[2]);
    await expect(members.locator('.group_member')).toHaveCount(2);
    await memberTag.focus();
    await memberTag.press('Enter');
    await expect(members.locator('.group_member')).toHaveCount(1);
    await expect(members.locator('.group_member')).toHaveAttribute('data-avatar', avatars[0]);
    await expect(memberTag).toBeFocused();
    await memberTag.press('Space');
    await expect(memberTag).toHaveClass(/excluded/);
    await expect(members.locator('.group_member')).toHaveAttribute('data-avatar', avatars[1]);
    await memberTag.press('Space');
    await expect(members.locator('.group_member')).toHaveCount(2);

    await page.locator(CANDIDATE_SEARCH).fill('No results pending search');
    await candidateFilters.locator('.clearAllFilters').click();
    await expect(page.locator(CANDIDATE_SEARCH)).toHaveValue('');
    await expect(candidateTag).not.toHaveClass(/selected|excluded/);
    await page.locator(CANDIDATE_SEARCH).fill(prefix);
    await expect(candidates.locator('.group_member')).toHaveCount(2);
    await candidateFilters.locator('.filterByFavorites').click();
    await expect(candidates.locator('.group_member')).toHaveCount(1);
    await candidateTag.click();
    await testSetup.awaitST({ page });
    await page.evaluate(async id => {
        const { readGroups, cacheGroup } = await import('/scripts/group-store.js');
        cacheGroup((await readGroups([id])).get(id));
        const { openGroupById } = await import('/scripts/group-chats.js');
        await openGroupById(id);
    }, id);
    await showLists(page);
    await expect(candidateTag).toHaveClass(/selected/);
    await expect(candidateFilters.locator('.filterByFavorites')).toHaveClass(/selected/);
    await expect(page.locator(CANDIDATE_SEARCH)).toHaveValue(prefix);
    await expect(candidates.locator('.group_member')).toHaveCount(1);
    await expect(candidates.locator('.group_member')).toHaveAttribute('data-avatar', avatars[2]);
    await expect(memberTag).not.toHaveClass(/selected|excluded/);
});
