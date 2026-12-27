import { fetchOutgoing } from '../outgoing-fetch.js';

const API_OPENROUTER = 'https://openrouter.ai/api/v1';

/**
 * Names of the OpenRouter providers serving `model` (`author/slug`); [] when OpenRouter doesn't say.
 * @param {string} model
 * @returns {Promise<string[]>}
 */
export async function openRouterModelProviders(model) {
    const response = await fetchOutgoing(`${API_OPENROUTER}/models/${model}/endpoints`, {
        method: 'GET',
        headers: {
            'Accept': 'application/json',
        },
    });

    if (!response.ok) {
        return [];
    }

    /** @type {any} */
    const data = await response.json();
    const endpoints = data?.data?.endpoints || [];
    return endpoints.map(e => e.provider_name);
}

/**
 * OpenRouter's credits for API key `key`, in US dollars; null when OpenRouter doesn't say.
 * @param {string} key
 * @returns {Promise<{ remaining: number, total_credits: number, total_usage: number } | null>}
 */
export async function openRouterCredits(key) {
    const response = await fetchOutgoing(`${API_OPENROUTER}/credits`, {
        method: 'GET',
        headers: {
            'Accept': 'application/json',
            'Authorization': `Bearer ${key}`,
        },
    });

    if (!response.ok) {
        console.warn('OpenRouter credits request failed', response.statusText);
        return null;
    }

    /** @type {any} */
    const data = await response.json();
    const totalCredits = data.data?.total_credits ?? 0;
    const totalUsage = data.data?.total_usage ?? 0;
    return { remaining: totalCredits - totalUsage, total_credits: totalCredits, total_usage: totalUsage };
}
