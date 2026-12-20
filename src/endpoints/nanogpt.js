import express from 'express';
import { connectionSecret } from './secrets.js';
import { connectionOfRequest } from '../settings-reads.js';
import { carriedSettings } from './settings.js';
import { fetchOutgoing } from '../outgoing-fetch.js';

export const router = express.Router();
const API_NANOGPT = 'https://nano-gpt.com/api';

/**
 * Parses a numeric API value, returning 0 for missing or invalid values.
 * @param {unknown} value Value to parse.
 * @returns {number}
 */
function parseNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
}

/**
 * Normalizes a NanoGPT usage bucket.
 * @param {any} usage Usage bucket from NanoGPT.
 * @returns {{ used: number, remaining: number, percentUsed: number, resetAt: number } | null}
 */
function normalizeUsage(usage) {
    if (!usage || typeof usage !== 'object') {
        return null;
    }

    return {
        used: parseNumber(usage.used),
        remaining: parseNumber(usage.remaining),
        percentUsed: parseNumber(usage.percentUsed),
        resetAt: parseNumber(usage.resetAt),
    };
}

/**
 * NanoGPT's balances and subscription usage for API key `key`; null when NanoGPT doesn't say.
 * @param {string} key
 * @returns {Promise<any>}
 */
export async function nanoGptCredits(key) {
    const headers = {
        'Accept': 'application/json',
        'x-api-key': key,
    };

    // Fetch both Pay-As-You-Go balance and subscription usage at the same time.
    const [balanceReq, subReq] = await Promise.allSettled([
        fetchOutgoing(`${API_NANOGPT}/check-balance`, { method: 'POST', headers }),
        fetchOutgoing(`${API_NANOGPT}/subscription/v1/usage`, { method: 'GET', headers }),
    ]);

    if (balanceReq.status !== 'fulfilled' || !balanceReq.value.ok) {
        console.warn('NanoGPT balance request failed', balanceReq.status === 'fulfilled' ? balanceReq.value.statusText : balanceReq.reason);
        return null;
    }

    /** @type {any} */
    const balanceData = await balanceReq.value.json();
    /** @type {any} */
    const result = {
        usd_balance: parseNumber(balanceData.usd_balance),
        nano_balance: parseNumber(balanceData.nano_balance),
        subscription: null,
    };

    if (subReq.status === 'fulfilled' && subReq.value.ok) {
        /** @type {any} */
        const subData = await subReq.value.json();
        if (subData.active) {
            result.subscription = {
                active: true,
                state: String(subData.state || ''),
                allowOverage: Boolean(subData.allowOverage),
                period: {
                    currentPeriodEnd: String(subData.period?.currentPeriodEnd || ''),
                },
                limits: {
                    weeklyInputTokens: parseNumber(subData.limits?.weeklyInputTokens),
                    dailyInputTokens: parseNumber(subData.limits?.dailyInputTokens),
                    dailyImages: parseNumber(subData.limits?.dailyImages),
                },
                weekly_tokens: normalizeUsage(subData.weeklyInputTokens),
                daily_tokens: normalizeUsage(subData.dailyInputTokens),
                daily_images: normalizeUsage(subData.dailyImages),
            };
        }
    } else if (subReq.status === 'fulfilled') {
        console.warn('NanoGPT subscription usage request failed', subReq.value.statusText);
    } else {
        console.warn('NanoGPT subscription usage request failed', subReq.reason);
    }

    return result;
}

router.post('/credits', carriedSettings('credits weren\'t checked'), async (req, res) => {
    try {
        const key = connectionSecret(req.user.directories, (await connectionOfRequest(req)).secret);

        if (!key) {
            console.warn('NanoGPT API key not found');
            return res.sendStatus(400);
        }

        const result = await nanoGptCredits(key);
        return result === null ? res.sendStatus(500) : res.json(result);
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});

/**
 * Whether NanoGPT lets a request choose `model`'s provider, and the ids of its available providers.
 * @param {string} model
 * @returns {Promise<{ supportsProviderSelection: boolean, providers: string[] }>}
 */
export async function nanoGptModelProviders(model) {
    const encodedModel = encodeURIComponent(model);
    const response = await fetchOutgoing(`${API_NANOGPT}/models/${encodedModel}/providers`, {
        method: 'GET',
        headers: {
            'Accept': 'application/json',
        },
    });

    if (!response.ok) {
        return { supportsProviderSelection: false, providers: [] };
    }

    /** @type {any} */
    const data = await response.json();
    const providers = Array.isArray(data?.providers)
        ? data.providers.filter(p => p?.available !== false).map(p => p.provider).filter(Boolean)
        : [];

    return {
        supportsProviderSelection: Boolean(data?.supportsProviderSelection),
        providers,
    };
}

router.post('/models/providers', async (req, res) => {
    try {
        const { model } = req.body;

        if (!model) {
            return res.status(400).json({ supportsProviderSelection: false, providers: [] });
        }

        return res.json(await nanoGptModelProviders(model));
    } catch (error) {
        console.error(error);
        return res.sendStatus(500);
    }
});
