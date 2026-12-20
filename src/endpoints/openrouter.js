import express from 'express';
import { connectionSecret } from './secrets.js';
import { connectionOfRequest } from '../settings-reads.js';
import { carriedSettings } from './settings.js';
import { fetchOutgoing } from '../outgoing-fetch.js';

export const router = express.Router();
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

router.post('/models/providers', async (req, res) => {
    try {
        return res.json(await openRouterModelProviders(req.body.model));
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

router.post('/credits', carriedSettings('credits weren\'t checked'), async (req, res) => {
    try {
        const key = connectionSecret(req.user.directories, (await connectionOfRequest(req)).secret);

        if (!key) {
            console.warn('OpenRouter API key not found');
            return res.sendStatus(400);
        }

        const response = await fetchOutgoing(`${API_OPENROUTER}/credits`, {
            method: 'GET',
            headers: {
                'Accept': 'application/json',
                'Authorization': `Bearer ${key}`,
            },
        });

        if (!response.ok) {
            console.warn('OpenRouter credits request failed', response.statusText);
            return res.sendStatus(500);
        }

        /** @type {any} */
        const data = await response.json();
        const totalCredits = data.data?.total_credits ?? 0;
        const totalUsage = data.data?.total_usage ?? 0;
        const remaining = totalCredits - totalUsage;

        return res.json({ remaining, total_credits: totalCredits, total_usage: totalUsage });
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});
