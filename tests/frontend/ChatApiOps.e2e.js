import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';
import { makeWorld } from './worlds.js';

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @returns {Promise<string>} avatar of the created character, whose chat is open on return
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

test.describe('chat-store and chat-metadata-ops', () => {
    test.beforeEach(testSetup.awaitST);

    test('chatOpSendNarrator, chatOpSendAs and chatOpSendComment insert at the given nodes and render in #chat', async ({ page }) => {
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

    test('setChatInjection, listChatInjections and removeChatInjections update script_injects with nothing left in changedMetadata', async ({ page }) => {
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

    test('setTimedEffect and getTimedEffect update timedWorldInfo with nothing left in changedMetadata', async ({ page }) => {
        const uid = 0;
        await makeWorld(page, 'Ops Lore', { [uid]: { uid, key: ['x'], content: 'Lore.', sticky: 2 } });
        await createAndOpen(page, 'Timmy');
        const result = await page.evaluate(async (uid) => {
            const ops = await import('/scripts/chat-metadata-ops.js');
            const { chat_metadata } = await import('/scripts/chat-state.js');
            const { changedMetadata } = await import('/scripts/metadata-store.js');
            await ops.setTimedEffect({ book: 'Ops Lore', uid, effect: 'sticky', active: true });
            const timed = await ops.getTimedEffect({ book: 'Ops Lore', uid, effect: 'sticky' });
            return { timed, stored: structuredClone(chat_metadata.timedWorldInfo), pending: Object.keys(changedMetadata()?.set ?? {}) };
        }, uid);
        expect(result.timed).toEqual({ active: true, remaining: 2 });
        expect(Object.keys(result.stored.sticky)).toEqual([`Ops Lore.${uid}`]);
        expect(result.pending).not.toContain('timedWorldInfo');
    });
});
