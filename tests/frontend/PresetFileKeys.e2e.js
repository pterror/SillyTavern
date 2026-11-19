import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

test.describe('Preset files', () => {
    test.beforeEach(testSetup.awaitST);

    test('a text completion preset holds its samplers and the lengths, not the connection or streaming', async ({ page }) => {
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

    test('a context template holds the power user keys it carries', async ({ page }) => {
        const preset = await page.evaluate(async () => {
            const { getPresetManager } = await import('./scripts/preset-manager.js');
            const { power_user } = await import('./scripts/power-user.js');
            power_user.trim_sentences = true;
            return getPresetManager('context').getPresetSettings('Probe');
        });
        expect(preset.name).toBe('Probe');
        expect(preset.trim_sentences).toBe(true);
        expect(typeof preset.always_force_name2).toBe('boolean');
        expect(typeof preset.story_string).toBe('string');
        expect(Object.hasOwn(preset, 'genamt')).toBe(false);
    });

    test('a file saved through the compatibility route can be renamed and deleted through preset actions', async ({ page }) => {
        const result = await page.evaluate(async () => {
            const { getRequestHeaders } = await import('./scripts/request-headers.js');
            const { newUi } = await import('./scripts/new-ui-page.js');
            const { getPresetManager } = await import('./scripts/preset-manager.js');
            const post = (url, body) => fetch(url, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
            const saved = await (await post('/api/presets/save', { apiId: 'textgenerationwebui', name: 'Probe/Route', preset: { temp: 0.42 } })).json();
            const listed = await (await post('/api/settings/get', {})).json();
            const index = listed.textgenerationwebui_preset_names.indexOf(saved.name);
            const text = index === -1 ? null : JSON.parse(listed.textgenerationwebui_presets[index]);
            const manager = getPresetManager('textgenerationwebui');
            const taken = await newUi().presets.rename('textgenerationwebui', saved.name, 'Default').then(() => '', error => error.message);
            await newUi().presets.rename('textgenerationwebui', saved.name, 'Probe Renamed');
            const renamed = manager.getCompletionPresetByName('Probe Renamed');
            await newUi().presets.remove('textgenerationwebui', 'Probe Renamed');
            const deleted = !manager.getAllPresets().includes('Probe Renamed');
            const again = await newUi().presets.remove('textgenerationwebui', 'Probe Renamed').then(() => '', error => error.message);
            const badApi = (await post('/api/presets/save', { apiId: 'nope', name: 'x', preset: {} })).status;
            return { saved, text, taken, renamed, deleted, again, badApi };
        });
        expect(result.saved).toEqual({ name: 'ProbeRoute' });
        expect(result.text).toEqual({ temp: 0.42 });
        expect(result.taken).toBe('The name is invalid or already taken.');
        expect(result.renamed).toEqual({ temp: 0.42 });
        expect(result.deleted).toBe(true);
        expect(result.again).toBe('The preset no longer exists.');
        expect(result.badApi).toBe(400);
    });
});
