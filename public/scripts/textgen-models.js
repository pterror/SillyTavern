import { amount_gen, max_context } from './generation-params.js';
import { eventSource, event_types } from './events.js';
import { textgenerationwebui_settings as textgen_settings, textgen_types } from './textgen-settings.js';

/** OpenRouter's text completion model list, as its status check answered; it prices `#or_prompt_cost`. */
let openRouterModels = [];

/**
 * @param {unknown} data the OpenRouter status check's model list
 */
export function rememberOpenRouterModels(data) {
    if (!Array.isArray(data)) {
        console.error('Invalid OpenRouter models data', data);
        return;
    }
    openRouterModels = data;
    calculateOpenRouterCost();
}

function calculateOpenRouterCost() {
    if (textgen_settings.type !== textgen_types.OPENROUTER) {
        return;
    }

    let cost = 'Unknown';
    const model = openRouterModels.find(x => x.id === textgen_settings.openrouter_model);

    if (model?.pricing) {
        const completionCost = Number(model.pricing.completion);
        const promptCost = Number(model.pricing.prompt);
        const completionTokens = amount_gen;
        const promptTokens = (max_context - completionTokens);
        const totalCost = (completionCost * completionTokens) + (promptCost * promptTokens);
        if (!isNaN(totalCost)) {
            cost = '$' + totalCost.toFixed(3);
        }
    }

    $('#or_prompt_cost').text(cost);

    // Schedule an update when settings change
    eventSource.removeListener(event_types.SETTINGS_UPDATED, calculateOpenRouterCost);
    eventSource.once(event_types.SETTINGS_UPDATED, calculateOpenRouterCost);
}
