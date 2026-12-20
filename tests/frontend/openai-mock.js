import { connectWith } from './frontent-test-utils.js';

export { startOpenAICompat } from './openai-mock-server.js';

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} url
 * @param {string} [model]
 */
export async function connectOpenAICompat(page, url, model = 'mock-chat-model') {
    await connectWith(page, {
        main_api: 'openai',
        'oai_settings.chat_completion_source': 'custom',
        'oai_settings.custom_url': url,
        'oai_settings.custom_model': model,
    });
}
