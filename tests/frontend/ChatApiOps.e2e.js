import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @returns {Promise<string>} the new character's avatar, its chat open
 */
async function createAndOpen(page, name) {
    const avatar = await page.evaluate(async (name) => {
        // @ts-ignore
        const ctx = stTest.context();
        const form = new FormData();
        form.append('ch_name', name);
        form.append('first_mes', 'Greeting.');
        const headers = ctx.getRequestHeaders();
        delete headers['Content-Type'];
        const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
        return (await response.text()).trim();
    }, name);
    await page.evaluate(async (avatar) => {
        // @ts-ignore
        await stTest.context().selectCharacterById(avatar);
    }, avatar);
    await expect(page.locator('#avatar_url_pole')).toHaveValue(avatar);
    return avatar;
}

test.describe('chat API operations', () => {
    test.beforeEach(testSetup.awaitST);

    test('sends as a narrator, a character and a comment, and shows each where it went', async ({ page }) => {
        await createAndOpen(page, 'Opsy');
        const result = await page.evaluate(async () => {
            // @ts-ignore
            const ctx = stTest.context();
            const store = await import('/scripts/chat-store.js');
            const line = () => ctx.chat.map((/** @type {any} */ m) => [m.name, m.mes, typeof m.node_id === 'string' && !m.node_id.startsWith('provisional')]);
            const narrated = await store.chatOpSendNarrator({ text: 'Night falls.' });
            const afterNarrator = line();
            const said = await store.chatOpSendAs({ name: 'Opsy', text: 'Hello.', compact: true });
            const between = await store.chatOpSendComment({ text: 'Between.', after: ctx.chat[1].node_id, before: ctx.chat[2].node_id });
            return {
                narrated, said, between, afterNarrator, line: line(),
                shown: [...document.querySelectorAll('#chat .mes .mes_text')].map(e => e.textContent?.trim()),
                nodes: ctx.chat.map((/** @type {any} */ m) => m.node_id),
            };
        });
        expect(result.afterNarrator.map(([, mes]) => mes)).toEqual(['Greeting.', 'Night falls.']);
        expect(result.line.map(([name, mes]) => [name, mes])).toEqual([['Opsy', 'Greeting.'], ['System', 'Night falls.'], ['Note', 'Between.'], ['Opsy', 'Hello.']]);
        expect(result.nodes.slice(1)).toEqual([result.narrated, result.between, result.said]);
        expect(result.shown).toEqual(['Greeting.', 'Night falls.', 'Between.', 'Hello.']);
    });

    test('sets, lists and removes the chat\'s injections, its metadata in step', async ({ page }) => {
        await createAndOpen(page, 'Metty');
        const result = await page.evaluate(async () => {
            const ops = await import('/scripts/chat-metadata-ops.js');
            const { chat_metadata } = await import('/scripts/chat-state.js');
            const { changedMetadata } = await import('/scripts/metadata-store.js');
            await ops.setChatInjection('mood', { text: 'Cheerful.', position: 'chat', depth: 1 });
            const set = structuredClone(chat_metadata.script_injects);
            const listed = await ops.listChatInjections();
            const removed = await ops.removeChatInjections({ all: true });
            return { set, listed, removed, afterRemove: structuredClone(chat_metadata.script_injects), pending: Object.keys(changedMetadata()?.set ?? {}) };
        });
        expect(result.set).toEqual({ mood: { value: 'Cheerful.', position: 1, depth: 1, scan: false, role: 0, filter: null } });
        expect(result.listed).toEqual({ mood: { text: 'Cheerful.', position: 'chat', depth: 1, role: 'system', scan: false, filter: null } });
        expect(result.removed).toEqual(['mood']);
        expect(result.afterRemove).toEqual({});
        expect(result.pending).not.toContain('script_injects');
    });

    test('sets and reads a lorebook entry\'s timed effect in the chat, its metadata in step', async ({ page }) => {
        await createAndOpen(page, 'Timmy');
        const result = await page.evaluate(async () => {
            // @ts-ignore
            const ctx = stTest.context();
            const ops = await import('/scripts/chat-metadata-ops.js');
            const { chat_metadata } = await import('/scripts/chat-state.js');
            const { changedMetadata } = await import('/scripts/metadata-store.js');
            const headers = ctx.getRequestHeaders();
            const post = async (/** @type {string} */ path, /** @type {object} */ body) => (await fetch(path, { method: 'POST', headers, body: JSON.stringify(body) })).json();
            await post('/api/worldinfo/create', { name: 'Ops Lore' });
            const made = await post('/api/worldinfo/entry/create', { name: 'Ops Lore', data: { key: ['x'], content: 'Lore.', sticky: 2 } });
            await ops.setTimedEffect({ book: 'Ops Lore', uid: made.entry.uid, effect: 'sticky', active: true });
            const timed = await ops.getTimedEffect({ book: 'Ops Lore', uid: made.entry.uid, effect: 'sticky' });
            return { timed, stored: structuredClone(chat_metadata.timedWorldInfo), pending: Object.keys(changedMetadata()?.set ?? {}), uid: made.entry.uid };
        });
        expect(result.timed).toEqual({ active: true, remaining: 2 });
        expect(Object.keys(result.stored.sticky)).toEqual([`Ops Lore.${result.uid}`]);
        expect(result.pending).not.toContain('timedWorldInfo');
    });
});
