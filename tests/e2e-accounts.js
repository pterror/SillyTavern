import path from 'node:path';

/**
 * The handle of the seed's account and of each test's: the store keeps an account's own settings and default sessions
 * under its handle, so an account made from the seed's folder has the seed's handle.
 */
export const ACCOUNT_HANDLE = 'e2e-user';
/** The account's name, the one a server without accounts gives its only user */
export const ACCOUNT_NAME = 'User';

/**
 * @param {string} seedRoot the seed's data root
 * @returns {string} the seed's account folder, which every test's account is made from
 */
export function seedAccountOf(seedRoot) {
    return path.join(seedRoot, ACCOUNT_HANDLE);
}

/**
 * Logs an API client into an account without a password; the client keeps the session's cookies from then on.
 * @param {import('@playwright/test').APIRequestContext} api
 * @param {string} handle
 * @returns {Promise<string>} the session's CSRF token, which each of the client's later posts sends
 */
export async function logIn(api, handle) {
    const { token } = await (await api.get('/csrf-token')).json();
    const response = await api.post('/api/users/login', { data: { handle }, headers: { 'X-CSRF-Token': token } });
    if (!response.ok()) throw new Error(`logging into ${handle} failed: ${response.status()} ${await response.text()}`);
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
