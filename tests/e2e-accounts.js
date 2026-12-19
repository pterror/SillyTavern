import path from 'node:path';

/**
 * Handle of the seed account and of every test account. The store keys an account's settings and default sessions by
 * handle, so accounts copied from the seed folder must keep the seed's handle.
 */
export const ACCOUNT_HANDLE = 'e2e-user';
/** Account name; the same name a server without accounts gives its only user */
export const ACCOUNT_NAME = 'User';

/**
 * @param {string} seedRoot the seed data root
 * @returns {string} the seed account folder, copied for every test account
 */
export function seedAccountOf(seedRoot) {
    return path.join(seedRoot, ACCOUNT_HANDLE);
}

/**
 * Logs `api` into account `handle` without a password; `api` keeps the session cookies.
 * @param {import('@playwright/test').APIRequestContext} api
 * @param {string} handle
 * @returns {Promise<string>} the session's CSRF token, for `X-CSRF-Token` on later posts
 */
export async function logIn(api, handle) {
    const { token } = await (await api.get('/csrf-token')).json();
    const response = await api.post('/api/users/login', { data: { handle }, headers: { 'X-CSRF-Token': token } });
    if (!response.ok()) throw new Error(`login as ${handle} failed: ${response.status()} ${await response.text()}`);
    return token;
}

/**
 * @param {import('@playwright/test').APIRequestContext} api
 * @param {string} token
 * @param {string} pathname
 * @param {object} data
 */
export async function post(api, token, pathname, data) {
    const response = await api.post(pathname, { data, headers: { 'X-CSRF-Token': token } });
    if (!response.ok()) throw new Error(`${pathname} failed: ${response.status()} ${await response.text()}`);
    return response;
}
