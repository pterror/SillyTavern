import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

test.describe('deleting assistant messages with tool calls', () => {
    test.beforeEach(testSetup.awaitST);

    test('deletes preceding tool calls', async ({ page }) => {
        const result = await page.evaluate(async () => {
            const { addOneMessage, chat, deleteMessage, reloadCurrentChat } = await import('./script.js');
            await window.stTest.context().openCharacterChat('default_Seraphina.png');
            const testMessages = new Set(['Run a tool', 'Tool result', 'Done']);
            const snapshot = () => chat
                .filter(message => testMessages.has(message.mes))
                .map(message => ({
                    mes: message.mes,
                    toolCall: Array.isArray(message.extra?.tool_invocations),
                }));

            const addMessages = async () => {
                const messages = [
                    { name: 'User', is_user: true, is_system: false, mes: 'Run a tool', extra: {} },
                    {
                        name: 'System',
                        is_user: false,
                        is_system: true,
                        mes: 'Tool result',
                        extra: { isSmallSys: true, tool_invocations: [{ id: 'call-1', name: 'lookup' }] },
                    },
                    { name: 'Assistant', is_user: false, is_system: false, mes: 'Done', extra: {} },
                ];
                for (const message of messages) {
                    chat.push(message);
                    await addOneMessage(message);
                }
            };

            await addMessages();
            await deleteMessage(chat.length - 1, undefined, false);
            const automatic = snapshot();

            await reloadCurrentChat();
            await addMessages();
            document.querySelector('#option_delete_mes').click();
            const lastMessage = window['$'](`.mes[mesid="${chat.length - 1}"]`);
            while (!lastMessage.children('.del_checkbox').is(':visible')) {
                await new Promise(resolve => setTimeout(resolve, 10));
            }
            lastMessage.trigger('click');
            const { eventSource, eventTypes } = window.stTest.context();
            const deleted = new Promise(resolve => eventSource.once(eventTypes.MESSAGE_DELETED, resolve));
            document.querySelector('#dialogue_del_mes_ok').click();
            await deleted;
            const deleteMode = snapshot();

            return { automatic, deleteMode };
        });

        expect(result.automatic).toEqual([{ mes: 'Run a tool', toolCall: false }]);
        expect(result.deleteMode).toEqual([{ mes: 'Run a tool', toolCall: false }]);
    });
});
