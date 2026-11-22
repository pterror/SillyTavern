import { test, expect } from './fixtures.js';
import { testSetup, chatBox } from './frontent-test-utils.js';
import { createCharacter, openCharacter } from './llamacpp-mock.js';
import { connectOpenAICompat, startOpenAICompat } from './openai-mock.js';

for (const streaming of [true, false]) {
    test(`loads prompt details on opening the panel, never after a reply (${streaming ? 'streaming' : 'whole'})`, async ({ page }) => {
        const mock = await startOpenAICompat();
        try {
            await testSetup.awaitST({ page });
            await connectOpenAICompat(page, mock.url);
            const avatar = await createCharacter(page, `PromptDemand-${Date.now()}`);
            await openCharacter(page, avatar);
            await page.evaluate(async (streaming) => {
                const { oai_settings } = await import('/scripts/chat-completion-settings.js');
                oai_settings.stream_openai = streaming;
                await (await import('/script.js')).saveSettings('oai_settings');
            }, streaming);

            const prompts = [];
            page.on('request', request => {
                if (new URL(request.url()).pathname === '/api/generation/prompt') prompts.push(request);
            });
            await chatBox(page).fill('Hello');
            await page.locator('#send_but').click();
            await expect(page.locator('#chat .mes[mesid="2"] .mes_text')).toContainText('Mock reply.', { timeout: 30000 });
            await expect(page.locator('#send_but')).toBeVisible();
            // Allow the old post-reply debounce to fire before checking for unwanted requests.
            // eslint-disable-next-line playwright/no-wait-for-timeout
            await page.waitForTimeout(2500);
            expect(prompts).toHaveLength(0);
            const counts = await page.evaluate(async () => {
                const { promptManager } = await import('/scripts/chat-completion-settings.js');
                return { total: promptManager.tokenUsage, messages: promptManager.sentMessages.size };
            });
            expect(counts.total).toBeGreaterThan(0);
            expect(counts.messages).toBe(0);

            await page.locator('#leftNavDrawerIcon').click();
            await page.locator('label[for="lm_button_panel_pin"]').click();
            await expect.poll(() => prompts.length).toBe(1);
            await expect(page.locator('#completion_prompt_manager_list li[data-pm-identifier="chatHistory"] .prompt_manager_prompt_tokens'))
                .toHaveAttribute('data-pm-tokens', /^\d+$/);
            await chatBox(page).fill('Another reply with the panel open');
            await page.locator('#send_but').click();
            await expect(page.locator('#chat .mes[mesid="4"] .mes_text')).toContainText('Mock reply.', { timeout: 30000 });
            await expect(page.locator('#send_but')).toBeVisible();
            await expect(page.locator('#left-nav-panel')).toBeVisible();
            // eslint-disable-next-line playwright/no-wait-for-timeout
            await page.waitForTimeout(2500);
            expect(prompts).toHaveLength(1);
            await page.locator('#completion_prompt_manager_list li[data-pm-identifier="chatHistory"] .prompt-manager-inspect-action').click();
            await expect.poll(() => prompts.length).toBe(2);
            await expect(page.locator('#completion_prompt_manager_popup_inspect')).toBeVisible();
            await page.locator('dialog[open]').getByRole('button', { name: 'Close', exact: true }).click();
            await page.locator('#leftNavDrawerIcon').click();
            const closedCount = prompts.length;
            await page.evaluate(async () => {
                const { eventSource, event_types } = await import('/scripts/events.js');
                await eventSource.emit(event_types.MESSAGE_RECEIVED, 2, 'normal');
            });
            // eslint-disable-next-line playwright/no-wait-for-timeout
            await page.waitForTimeout(2500);
            expect(prompts).toHaveLength(closedCount);
        } finally {
            await mock.close();
        }
    });
}
