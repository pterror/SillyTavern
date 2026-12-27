import { sha256 } from '../lib.js';
import { getRequestHeaders } from './request-headers.js';
import { t } from './i18n.js';
import { newUi } from './new-ui-page.js';
import { Popup } from './popup.js';
import { uuidv4 } from './utils.js';

// Getting an OpenRouter API key by its login (OAuth with PKCE). The key manager is on the Connection page.

const OPENROUTER = 'api_key_openrouter';
// Kept for the trip to OpenRouter and back, which is in this tab.
const VERIFIER = 'openrouter_code_verifier';

/**
 * @param {string} route of `/api/secrets`
 * @param {object} [body]
 * @returns {Promise<any | null>} the answer, or null if the request failed
 */
async function post(route, body) {
    try {
        const response = await fetch(`/api/secrets/${route}`, {
            method: 'POST',
            headers: getRequestHeaders({ omitContentType: body === undefined }),
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return response.ok ? await response.json() : null;
    } catch (error) {
        console.error(`/api/secrets/${route} failed`, error);
        return null;
    }
}

/**
 * @param {string} input
 * @returns {string} S256 code challenge of `input`, base64url
 */
const generateChallenge = (input) => {
    const hashBytes = sha256.array(new TextEncoder().encode(input));
    return btoa(String.fromCharCode(...hashBytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/** Sends the user to OpenRouter to authorize; `checkOpenRouterAuth` takes the answer when they come back. */
export async function authorizeOpenRouter() {
    if ((await post('read'))?.[OPENROUTER]) {
        const confirmed = await Popup.show.confirm(t`OpenRouter API key already exists`, t`Do you really wish to create a new OpenRouter key? Your existing key will not be deleted.`);
        if (!confirmed) {
            return;
        }
    }

    const codeVerifier = uuidv4() + uuidv4();
    sessionStorage.setItem(VERIFIER, codeVerifier);

    const redirectUrl = new URL('/callback/openrouter', window.location.origin);
    location.href = `https://openrouter.ai/auth?callback_url=${encodeURIComponent(redirectUrl.toString())}&code_challenge=${generateChallenge(codeVerifier)}&code_challenge_method=S256`;
}

/**
 * If the URL has OpenRouter's authorization code, exchanges it for an API key, stores the key and makes it the
 * connection's.
 * @returns {Promise<void>}
 */
export async function checkOpenRouterAuth() {
    const params = new URLSearchParams(location.search);
    if (params.get('source') === 'openrouter') {
        try {
            const code = new URLSearchParams(params.get('query')).get('code');
            if (!code) {
                throw new Error('OpenRouter authorization code not found in URL');
            }

            const codeVerifier = sessionStorage.getItem(VERIFIER);
            if (!codeVerifier) {
                throw new Error('OpenRouter code verifier not found');
            }

            const response = await fetch('https://openrouter.ai/api/v1/auth/keys', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    code: code,
                    code_verifier: codeVerifier,
                    code_challenge_method: 'S256',
                }),
            });

            if (!response.ok) {
                throw new Error('OpenRouter exchange error');
            }

            const data = await response.json();
            if (!data || !data.key) {
                throw new Error('OpenRouter invalid response');
            }

            const stored = await post('write', { key: OPENROUTER, value: data.key });
            if (!stored?.id || !(await newUi().settings.setValue('connection/secret', stored.id))) {
                throw new Error('OpenRouter token not saved');
            }
            toastr.success('OpenRouter token saved');
        } catch (err) {
            toastr.error('Could not verify OpenRouter token. Please try again.');
            console.error('OpenRouter OAuth error:', err);
        } finally {
            window.history.pushState({}, '', window.location.href.split('?')[0]);
        }
    }

    // A verifier left from a trip that never came back.
    sessionStorage.removeItem(VERIFIER);
}
