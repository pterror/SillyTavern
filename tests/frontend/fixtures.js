import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { test as base, expect } from '@playwright/test';
import { rejectedLogOf, startServer } from '../e2e-st-server.js';
import { leavesMachine } from '../e2e-loopback-only.js';
import { FAILED_MARKER, WORKER_DONE_MARKER } from '../e2e-run-root.js';
import { ACCOUNT_HANDLE, ACCOUNT_NAME, logIn, post, seedAccountOf } from '../e2e-accounts.js';
import { followConnection } from './connection.js';
import { installTestContext } from './test-context.js';

/**
 * @param {import('@playwright/test').Page} page
 */
function awaitTestContextOnNavigation(page) {
    for (const name of /** @type {const} */ (['goto', 'reload'])) {
        const navigate = page[name].bind(page);
        page[name] = async (...args) => {
            const response = await navigate(...args);
            await page.waitForFunction(() => !window['stTest'] || window['stTest'].ready());
            return response;
        };
    }
}

/** @type {WeakSet<import('@playwright/test').BrowserContext>} */
const installedContexts = new WeakSet();

/**
 * The running test's account: the login `storageState` every context created during the test uses, and those contexts
 * @type {{ storageState: { cookies: any[], origins: [] }, contexts: Set<import('@playwright/test').BrowserContext> } | null}
 */
let testAccount = null;

/** @type {string[]} non-loopback URLs requested by this worker's pages; the browser proxy refuses them */
const rejectedByPages = [];

/**
 * Unroutes the context and its pages before close, so no route handler fetches through a closing context.
 * @param {import('@playwright/test').BrowserContext} context
 */
async function endRoutes(context) {
    await Promise.all(context.pages().map(page => page.unrouteAll({ behavior: 'ignoreErrors' })));
    await context.unrouteAll({ behavior: 'ignoreErrors' });
}

/**
 * Browser proxy for all non-loopback traffic; destroys each connection without a response
 * @returns {Promise<{ port: number, close: () => Promise<void> }>}
 */
function rejectingProxy() {
    const server = net.createServer(socket => socket.destroy());
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const { port } = /** @type {net.AddressInfo} */ (server.address());
            resolve({ port, close: () => new Promise(done => server.close(() => done(undefined))) });
        });
    });
}

/** @param {import('@playwright/test').BrowserContext} context */
async function installInContext(context) {
    if (installedContexts.has(context)) return;
    installedContexts.add(context);
    context.on('request', request => {
        if (leavesMachine(new URL(request.url()))) rejectedByPages.push(request.url());
    });
    await context.addInitScript(installTestContext);
    for (const each of [awaitTestContextOnNavigation, followConnection]) {
        context.pages().forEach(each);
        context.on('page', each);
    }
}

/**
 * @param {import('@playwright/test').Browser} browser
 * @returns {import('@playwright/test').Browser}
 */
function installInBrowser(browser) {
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (options) => {
        const account = testAccount;
        const context = await newContext(account ? { storageState: account.storageState, ...options } : options);
        if (account) {
            account.contexts.add(context);
            context.once('close', () => account.contexts.delete(context));
        }
        await installInContext(context);
        return context;
    };
    return browser;
}

/**
 * @typedef {object} PastLoopback non-loopback requests from the test's pages and server, all refused; the test fails
 *   if any are left untaken
 * @property {() => string[]} take returns the requests since the last `take`
 */

/**
 * @typedef {object} Account per-test account: a copy of the seed account (empty with `freshAccount`), deleted after
 *   the test; every test on a worker gets a new account under the same handle
 * @property {string} handle
 * @property {string} root the account's data folder
 */

export const test = base.extend({
    freshAccount: [false, { option: true }],
    /** @type {[Record<string, string | Buffer> | null, any]} */
    upstreamFiles: [null, { option: true }],

    stServer: [async ({}, use) => {
        const runRoot = process.env.ST_E2E_RUN_ROOT;
        if (!runRoot) {
            throw new Error('ST_E2E_RUN_ROOT must be set (by playwright.config.js)');
        }
        const dataRoot = fs.mkdtempSync(path.join(runRoot, 'worker-'));
        const server = await startServer(dataRoot, { accounts: true });
        try {
            await use({ baseURL: server.baseURL, dataRoot, seedAccount: seedAccountOf(path.join(runRoot, 'seed')) });
        } finally {
            await server.stop();
        }
        fs.writeFileSync(path.join(dataRoot, WORKER_DONE_MARKER), '');
    }, { scope: 'worker', auto: true, timeout: 180000 }],

    /** API client logged in as `default-user`; creates and deletes the test accounts */
    admin: [async ({ playwright, stServer }, use) => {
        const api = await playwright.request.newContext({ baseURL: stServer.baseURL });
        try {
            const token = await logIn(api, 'default-user');
            await use({ post: (/** @type {string} */ pathname, /** @type {object} */ data) => post(api, token, pathname, data) });
        } finally {
            await api.dispose();
        }
    }, { scope: 'worker' }],

    /** @type {[Account, any]} */
    account: [async ({ playwright, stServer, admin, freshAccount, upstreamFiles }, use) => {
        const handle = ACCOUNT_HANDLE;
        const root = path.join(stServer.dataRoot, handle);
        if (fs.existsSync(root)) throw new Error(`folder of deleted account ${handle} still exists: ${root}`);
        if (freshAccount) {
            fs.mkdirSync(root);
        } else {
            if (upstreamFiles) throw new Error('upstreamFiles requires freshAccount: only a new store imports them');
            fs.cpSync(stServer.seedAccount, root, { recursive: true, preserveTimestamps: true });
        }
        for (const [file, content] of Object.entries(upstreamFiles ?? {})) {
            const at = path.join(root, file);
            fs.mkdirSync(path.dirname(at), { recursive: true });
            fs.writeFileSync(at, content);
        }
        await admin.post('/api/users/create', { handle, name: ACCOUNT_NAME });
        try {
            const api = await playwright.request.newContext({ baseURL: stServer.baseURL });
            let storageState;
            try {
                await logIn(api, handle);
                storageState = /** @type {{ cookies: any[], origins: [] }} */ (await api.storageState());
            } finally {
                await api.dispose();
            }
            const contexts = new Set();
            testAccount = { storageState, contexts };
            try {
                await use({ handle, root });
            } finally {
                testAccount = null;
                await Promise.all([...contexts].map(async context => {
                    await endRoutes(context);
                    await context.close();
                }));
            }
        } finally {
            await admin.post('/api/users/delete', { handle, purge: true });
        }
        if (fs.existsSync(root)) throw new Error(`account ${handle} was deleted but its folder remains: ${root}`);
    }, { auto: true }],

    // Depends on `account` so the default context logs into it and closes before the account is deleted.
    storageState: async ({ account: _account }, use) => {
        await use(/** @type {any} */ (testAccount?.storageState));
    },

    launchOptions: [async ({ launchOptions }, use) => {
        const proxy = await rejectingProxy();
        try {
            await use({
                ...launchOptions,
                proxy: { server: `http://127.0.0.1:${proxy.port}`, bypass: 'localhost,127.0.0.1,[::1]' },
                args: [...(launchOptions.args ?? []), '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1, EXCLUDE [::1]'],
            });
        } finally {
            await proxy.close();
        }
    }, { scope: 'worker' }],

    pastLoopback: [async ({ stServer }, use) => {
        const log = rejectedLogOf(stServer.dataRoot);
        const sizeOf = () => (fs.existsSync(log) ? fs.statSync(log).size : 0);
        let from = sizeOf();
        rejectedByPages.length = 0;
        const take = () => {
            const size = sizeOf();
            const byServer = size > from ? fs.readFileSync(log).subarray(from, size).toString().split('\n').filter(Boolean) : [];
            from = size;
            return [...rejectedByPages.splice(0).map(url => `the page asked for ${url}`), ...byServer.map(target => `the server asked for ${target}`)];
        };
        await use({ take });
        const left = take();
        if (left.length) throw new Error(`Test requested non-loopback addresses, which the e2e harness refuses (\`e2e-loopback-only.js\`): ${left.join('; ')}`);
    }, { auto: true }],

    failureMarker: [async ({ stServer }, use, testInfo) => {
        await use(undefined);
        if (testInfo.status !== testInfo.expectedStatus) {
            fs.appendFileSync(path.join(stServer.dataRoot, FAILED_MARKER), `${testInfo.titlePath.join(' > ')} (${testInfo.status})\n`);
        }
    }, { auto: true }],

    baseURL: async ({ stServer }, use) => {
        await use(stServer.baseURL);
    },

    browser: [async ({ browser }, use) => {
        await use(installInBrowser(browser));
    }, { scope: 'worker' }],

    playwright: [async ({ playwright }, use) => {
        for (const type of [playwright.chromium, playwright.firefox, playwright.webkit]) {
            const launch = type.launch.bind(type);
            type.launch = async (options) => installInBrowser(await launch(options));
        }
        await use(playwright);
    }, { scope: 'worker' }],

    context: async ({ context }, use) => {
        await installInContext(context);
        await use(context);
        await endRoutes(context);
    },
});

export { expect };
