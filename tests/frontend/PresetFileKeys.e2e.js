import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

test.describe('Preset files', () => {
    test.beforeEach(testSetup.awaitST);

    test('stores samplers and lengths but not connection in text completion presets', async ({ page }) => {
        const preset = await page.evaluate(async () => {
            const { getPresetManager } = await import('./scripts/preset-manager.js');
            return getPresetManager('textgenerationwebui').getPresetSettings('Probe');
        });
        const { amount_gen, max_context } = await page.evaluate(async () => {
            const params = await import('./scripts/generation-params.js');
            return { amount_gen: params.amount_gen, max_context: params.max_context };
        });
        expect(preset.temp).toBeDefined();
        expect(preset.genamt).toBe(amount_gen);
        expect(preset.max_length).toBe(max_context);
        for (const key of ['server_urls', 'type', 'streaming', 'llamacpp_model', 'preset']) {
            expect(Object.hasOwn(preset, key), key).toBe(false);
        }
    });

    test('stores power user keys in a context template', async ({ page }) => {
        const preset = await page.evaluate(async () => {
            const { getPresetManager } = await import('./scripts/preset-manager.js');
            const { power_user } = await import('./scripts/power-user.js');
            power_user.trim_sentences = true;
            return getPresetManager('context').getPresetSettings('Probe');
        });
        expect(preset.name).toBe('Probe');
        expect(preset.trim_sentences).toBe(true);
        expect(typeof preset.always_force_name2).toBe('boolean');
        expect(Array.isArray(preset.prompts)).toBe(true);
        expect(Object.hasOwn(preset, 'story_string')).toBe(false);
        expect(Object.hasOwn(preset, 'genamt')).toBe(false);
    });

});
