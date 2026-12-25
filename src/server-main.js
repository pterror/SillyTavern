// native node modules
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import net from 'node:net';
import dns from 'node:dns';
import process from 'node:process';
import http from 'node:http';
import https from 'node:https';

import cors from 'cors';
import { csrfSync } from 'csrf-sync';
import express from 'express';
import cookieSession from 'cookie-session';
import multer from 'multer';
import responseTime from 'response-time';
import helmet from 'helmet';
import bodyParser from 'body-parser';

// local library imports
import './fetch-patch.js';
import { serverDirectory } from './server-directory.js';

import { serverEvents, EVENT_NAMES } from './server-events.js';
import {
    initUserStorage,
    getCookieSecret,
    getCookieSessionName,
    ensurePublicDirectoriesExist,
    getUserDirectoriesList,
    migrateSystemPrompts,
    migrateUserData,
    requireLoginMiddleware,
    setUserDataMiddleware,
    shouldRedirectToLogin,
    cleanUploads,
    getSessionCookieAge,
    verifySecuritySettings,
    loginPageMiddleware,
    migratePublicOverrides,
} from './users.js';

import basicAuthMiddleware from './middleware/basicAuth.js';
import { makeTicket } from './connection-tickets.js';
import getWhitelistMiddleware from './middleware/whitelist.js';
import accessLoggerMiddleware, { getAccessLogPath, migrateAccessLog } from './middleware/accessLogWriter.js';
import multerMonkeyPatch from './middleware/multerMonkeyPatch.js';
import { initOutgoingRequests } from './outgoing-requests.js';
import cacheBuster from './middleware/cacheBuster.js';
import corsProxyMiddleware from './middleware/corsProxy.js';
import hostWhitelistMiddleware from './middleware/hostWhitelist.js';
import userCssMiddleware from './middleware/userCss.js';
import { FrontendAssets, frontendAssetMiddleware } from './frontend-assets.js';
import compressionMiddleware from './middleware/compression.js';
import { serveUi } from '@st/serve-ui';
import { themeDefaultsCss } from './theme-defaults-css.js';
import { MODULES as SETTINGS_MODULES } from '../packages/features/settings/settings-index.js';
import { STRICT as STRICT_SETTINGS } from '../public/scripts/settings-strictness.js';
import {
    getVersion,
    color,
    removeColorFormatting,
    getSeparator,
    safeReadFileSync,
    setupLogLevel,
    setWindowTitle,
    getConfigValue,
} from './util.js';
import { UPLOADS_DIRECTORY } from './constants.js';

// Routers
import { router as usersPublicRouter } from './endpoints/users-public.js';
import { keepOldStatsFiles } from './old-stats-file.js';
import { checkForNewContent } from './endpoints/content-manager.js';
import { init as settingsInit } from './endpoints/settings.js';
import { ServerStartup, setupPrivateEndpoints } from './server-startup.js';
import { diskCache, stopDroppedWatches } from './endpoints/characters.js';
import { closeUserStores, setStoreEngine, userStore } from './user-stores.js';
import { engineProblem, sendProblem, storeProblem } from './start-problem.js';
import { resumeAccounts } from './user-accounts.js';
import { initializeLocalImportScan, disposeLocalImportScan } from './local-import-scan.js';
import { migrateFlatSecrets } from './endpoints/secrets.js';
import { wasBrowserRecentlyConnected } from './browser-presence.js';
import { ensureEngine, EngineFetchError } from '../engine/fetch.js';
import { loadEngine, getEngine, EngineLoadError } from '../engine/load.js';

// Work around a node v20.0.0, v20.1.0, and v20.2.0 bug. The issue was fixed in v20.3.0.
// https://github.com/nodejs/node/issues/47822#issuecomment-1564708870
// Safe to remove once support for Node v20 is dropped.
if (process.versions && process.versions.node && process.versions.node.match(/20\.[0-2]\.0/)) {
    // @ts-ignore
    if (net.setDefaultAutoSelectFamily) net.setDefaultAutoSelectFamily(false);
}

// Unrestrict console logs display limit
util.inspect.defaultOptions.maxArrayLength = null;
util.inspect.defaultOptions.maxStringLength = null;
util.inspect.defaultOptions.depth = 4;

/** @type {import('./command-line.js').CommandLineArguments} */
const cliArgs = globalThis.COMMAND_LINE_ARGS;

if (!cliArgs.enableIPv6 && !cliArgs.enableIPv4) {
    console.error('error: You can\'t disable all internet protocols: at least IPv6 or IPv4 must be enabled.');
    process.exit(1);
}

// Set keep-alive preference for all HTTP/HTTPS requests.
http.globalAgent = new http.Agent({ keepAlive: cliArgs.enableKeepAlive });
https.globalAgent = new https.Agent({ keepAlive: cliArgs.enableKeepAlive });

const app = express();
app.use(helmet({
    contentSecurityPolicy: false,
}));
app.use(compressionMiddleware);
app.use(responseTime());

app.use(bodyParser.json({ limit: '500mb' }));
app.use(bodyParser.urlencoded({ extended: true, limit: '500mb' }));

// CORS Settings //
const corsEnabled = getConfigValue('cors.enabled', true, 'boolean');
if (corsEnabled) {
    const corsOrigin = getConfigValue('cors.origin', 'null');
    const corsMethods = getConfigValue('cors.methods', ['OPTIONS']);
    const corsAllowedHeaders = getConfigValue('cors.allowedHeaders', []);
    const corsExposedHeaders = getConfigValue('cors.exposedHeaders', []);
    const corsCredentials = getConfigValue('cors.credentials', false, 'boolean');
    const corsMaxAge = getConfigValue('cors.maxAge', null, 'number');

    /** @type {cors.CorsOptions} */
    const corsOptions = {
        origin: corsOrigin,
        methods: corsMethods,
        credentials: corsCredentials,
    };
    if (Array.isArray(corsAllowedHeaders) && corsAllowedHeaders.length > 0) {
        corsOptions.allowedHeaders = corsAllowedHeaders;
    }
    if (Array.isArray(corsExposedHeaders) && corsExposedHeaders.length > 0) {
        corsOptions.exposedHeaders = corsExposedHeaders;
    }
    if (corsMaxAge !== null && Number.isInteger(corsMaxAge)) {
        corsOptions.maxAge = corsMaxAge;
    }
    app.use(cors(corsOptions));
}

const usesBasicAuth = cliArgs.listen && cliArgs.basicAuthMode;
if (usesBasicAuth) {
    app.use(basicAuthMiddleware);
}

if (cliArgs.whitelistMode) {
    const whitelistMiddleware = await getWhitelistMiddleware();
    app.use(whitelistMiddleware);
}

app.use(hostWhitelistMiddleware);

/** @type {import('./start-problem.js').StartProblem|null} why the server runs without the app */
let startProblem = null;
app.use((_request, response, next) => (startProblem ? sendProblem(response, startProblem) : next()));

if (cliArgs.listen) {
    app.use(accessLoggerMiddleware());
}

app.use(cookieSession({
    name: getCookieSessionName(),
    sameSite: 'lax',
    httpOnly: true,
    maxAge: getSessionCookieAge(),
    secret: getCookieSecret(globalThis.DATA_ROOT),
}));

app.use(setUserDataMiddleware);

// CSRF Protection //
if (!cliArgs.disableCsrf) {
    const csrfSyncProtection = csrfSync({
        getTokenFromState: (req) => {
            if (!req.session) {
                console.error('(CSRF error) getTokenFromState: Session object not initialized');
                return;
            }
            return req.session.csrfToken;
        },
        getTokenFromRequest: (req) => {
            return req.headers['x-csrf-token']?.toString();
        },
        storeTokenInState: (req, token) => {
            if (!req.session) {
                console.error('(CSRF error) storeTokenInState: Session object not initialized');
                return;
            }
            req.session.csrfToken = token;
        },
        skipCsrfProtection: (req) => {
            return cliArgs.enableCorsProxy ? /^\/proxy\//.test(req.path) : false;
        },
        size: 32,
    });

    app.get('/csrf-token', (req, res) => {
        res.json({
            'token': csrfSyncProtection.generateToken(req),
            ...(usesBasicAuth ? { ticket: makeTicket() } : {}),
        });
    });

    // Customize the error message
    csrfSyncProtection.invalidCsrfTokenError.message = color.red('Invalid CSRF token. Please refresh the page and try again.');
    csrfSyncProtection.invalidCsrfTokenError.stack = undefined;

    app.use(csrfSyncProtection.csrfSynchronisedProtection);
} else {
    console.warn('\nCSRF protection is disabled. This will make your server vulnerable to CSRF attacks.\n');
    app.get('/csrf-token', (req, res) => {
        res.json({
            'token': 'disabled',
            ...(usesBasicAuth ? { ticket: makeTicket() } : {}),
        });
    });
}

// Static files
const frontendAssets = new FrontendAssets({
    publicDirectory: path.join(serverDirectory, 'public'),
    userCssPath: () => path.join(globalThis.DATA_ROOT, '_css', 'user.css'),
    moduleAliases: async () => (servedUi ? (await servedUi.current()).imports : {}),
});
const indexPath = path.join(serverDirectory, 'public', 'index.html');
/** @type {string|null} the build of the new page `frontendAssets.buildId` was last rendered with */
let indexUiBuild = null;

/**
 * @returns {Promise<{body: string, buildId: string}>}
 */
async function renderIndex() {
    const uiBuild = servedUi ? (await servedUi.current()).id : null;
    const rendered = await frontendAssets.renderIndex(indexPath);
    indexUiBuild = uiBuild;
    return rendered;
}

// Host index page
app.get('/', cacheBuster.middleware, async (request, response, next) => {
    if (shouldRedirectToLogin(request)) {
        const query = request.url.split('?')[1];
        const redirectUrl = query ? `/login?${query}` : '/login';
        return response.redirect(redirectUrl);
    }

    if (request.user) {
        try {
            await userStore(request.user.directories);
        } catch (error) {
            return sendProblem(response, storeProblem(error));
        }
    }

    try {
        const { body, buildId } = await renderIndex();
        response.setHeader('Cache-Control', 'no-cache');
        response.setHeader('ETag', `"${buildId}"`);
        response.type('html');
        if (request.fresh) {
            return response.status(304).end();
        }
        return response.send(body);
    } catch (error) {
        return next(error);
    }
});

// X-ST-Build on every API response lets a page loaded before an update detect it is outdated.
app.use('/api', async (_request, response, next) => {
    try {
        if (servedUi && (await servedUi.current()).id !== indexUiBuild) {
            await renderIndex();
        }
    } catch (error) {
        return next(error);
    }
    if (frontendAssets.buildId) response.setHeader('X-ST-Build', frontendAssets.buildId);
    next();
});

app.get('/api/frontend/build', async (request, response, next) => {
    if (shouldRedirectToLogin(request)) {
        return response.sendStatus(403);
    }
    try {
        const { buildId } = await renderIndex();
        response.setHeader('Cache-Control', 'no-store');
        return response.json({ buildId });
    } catch (error) {
        return next(error);
    }
});

// Callback endpoint for OAuth PKCE flows (e.g. OpenRouter)
app.get('/callback/:source?', (request, response) => {
    const source = request.params.source;
    const query = request.url.split('?')[1];
    const searchParams = new URLSearchParams();
    source && searchParams.set('source', source);
    query && searchParams.set('query', query);
    const path = `/?${searchParams.toString()}`;
    return response.redirect(307, path);
});

// Host login page
app.get('/login', loginPageMiddleware);

// Host frontend assets
app.use(frontendAssetMiddleware(frontendAssets));
/** @type {import('@st/serve-ui').ServedUi | null} */
let servedUi = null;
app.use((request, response, next) => (servedUi ? servedUi.router(request, response, next) : next()));
app.use(userCssMiddleware);
// The page can't read STRICT_SETTINGS from the environment, so the server serves it.
if (STRICT_SETTINGS) app.use('/scripts/settings-strictness.js', (request, response, next) => (['GET', 'HEAD'].includes(request.method) && request.path === '/' ? response.type('text/javascript').send('export const STRICT = true;\n') : next()));
app.use(express.static(path.join(serverDirectory, 'public'), {}));
// Serves the settings declarations (and the text tag setting.js re-exports) at their repo paths, which
// public/scripts/setting-schemas.js imports via settings-index.js.
for (const file of ['packages/features/settings/settings-index.js', 'packages/features/settings/setting.js', 'packages/protocol/src/text.js', ...SETTINGS_MODULES]) {
    const served = path.join(serverDirectory, ...file.split('/'));
    app.use(`/${file}`, (request, response, next) => (['GET', 'HEAD'].includes(request.method) && request.path === '/' ? response.sendFile(served) : next()));
}
// Theme color defaults for index.html and login.html.
const THEME_DEFAULTS_CSS = themeDefaultsCss();
app.use('/css/theme-defaults.css', (request, response, next) => (['GET', 'HEAD'].includes(request.method) && request.path === '/' ? response.type('css').send(THEME_DEFAULTS_CSS) : next()));
// Missing /lib files 404 instead of falling through to other routes.
app.use('/lib', (_request, response) => response.sendStatus(404));

// Public API
app.use('/api/users', usersPublicRouter);

// Everything below this line requires authentication
app.use(requireLoginMiddleware);
app.post('/api/ping', (request, response) => {
    if (request.query.extend && request.session) {
        request.session.touch = Date.now();
    }

    response.sendStatus(204);
});

if (cliArgs.enableCorsProxy) {
    app.use('/proxy/:url(*)', corsProxyMiddleware);
} else {
    app.use('/proxy/:url(*)', async (_, res) => {
        const message = 'CORS proxy is disabled. Enable it in config.yaml or use the --corsProxy flag.';
        res.status(404).send(message);
    });
}

// File uploads
const uploadsPath = path.join(cliArgs.dataRoot, UPLOADS_DIRECTORY);
app.use(multer({ dest: uploadsPath, limits: { fieldSize: 500 * 1024 * 1024 } }).single('avatar'));
app.use(multerMonkeyPatch);

app.get('/version', async function (_, response) {
    const data = await getVersion();
    response.send(data);
});

setupPrivateEndpoints(app);

/**
 * Tasks that need to be run before the server starts listening.
 * @returns {Promise<void>}
 */
async function preSetupTasks() {
    const version = await getVersion();

    // Print formatted header
    console.log();
    console.log(`SillyTavern ${version.pkgVersion}`);
    if (version.gitBranch && version.commitDate) {
        const date = new Date(version.commitDate);
        const localDate = date.toLocaleString('en-US', { timeZoneName: 'short' });
        console.log(`Running '${version.gitBranch}' (${version.gitRevision}) - ${localDate}`);
        if (!version.isLatest && ['staging', 'release'].includes(version.gitBranch)) {
            console.log('INFO: Currently not on the latest commit.');
            console.log('      Run \'git pull\' to update. If you have any merge conflicts, run \'git reset --hard\' and \'git pull\' to reset your branch.');
        }
    }
    console.log();

    const __t0 = process.hrtime.bigint();
    const __mark = (label) => {
        const now = process.hrtime.bigint();
        console.log(`[boot-timing] ${label}: +${Number(now - __t0) / 1e6}ms total`);
    };


    const directories = await getUserDirectoriesList();
    __mark('getUserDirectoriesList');
    await checkForNewContent(directories);
    __mark('checkForNewContent');
    migrateFlatSecrets(directories);
    __mark('migrateFlatSecrets');
    cleanUploads();
    __mark('cleanUploads');
    migrateAccessLog();
    __mark('migrateAccessLog');

    await initializeLocalImportScan();
    __mark('initializeLocalImportScan');

    {
        const __settingsStart = process.hrtime.bigint();
        settingsInit()
            .catch(err => console.error('Background settings backup failed:', err))
            .finally(() => console.log(`[boot-timing] settingsInit (background) took ${Number(process.hrtime.bigint() - __settingsStart) / 1e6}ms wall, finished at +${Number(process.hrtime.bigint() - __t0) / 1e6}ms total`));
    }
    await keepOldStatsFiles();
    __mark('keepOldStatsFiles');

    const consoleTitle = process.title;

    let isExiting = false;
    const exitProcess = async () => {
        if (isExiting) return;
        isExiting = true;
        diskCache.dispose();
        disposeLocalImportScan();
        await stopDroppedWatches();
        await closeUserStores();
        setWindowTitle(consoleTitle);
        process.exit();
    };

    // Set up event listeners for a graceful shutdown
    process.on('SIGINT', exitProcess);
    process.on('SIGTERM', exitProcess);
    for (const stream of [process.stdout, process.stderr]) {
        stream.on('error', (err) => {
            if (err?.code !== 'EPIPE') throw err;
        });
    }
    process.on('uncaughtException', (err) => {
        console.error('Uncaught exception:', err);
        exitProcess();
    });

    const privateRequestFilter = {
        listen: cliArgs.listen,
        enabled: !!getConfigValue('privateAddressWhitelist.enabled', false, 'boolean'),
        privateAddressWhitelist: getConfigValue('privateAddressWhitelist.allowedRanges', ['127.0.0.0/8', '::1/128']),
        logBlocked: !!getConfigValue('privateAddressWhitelist.log.blockedRequests', true, 'boolean'),
        logAllowed: !!getConfigValue('privateAddressWhitelist.log.allowedRequests', false, 'boolean'),
        allowUnresolvedHosts: !!getConfigValue('privateAddressWhitelist.allowUnresolvedHosts', false, 'boolean'),
    };
    initOutgoingRequests({
        enableKeepAlive: cliArgs.enableKeepAlive,
        privateRequestFilter,
        requestProxy: { enabled: cliArgs.requestProxyEnabled, url: cliArgs.requestProxyUrl, bypass: cliArgs.requestProxyBypass },
    });

    servedUi = await serveUi({ dev: process.env.ST_UI_DEV === '1', ...(process.env.ST_UI_DIST ? { outDir: process.env.ST_UI_DIST } : {}) });
    await renderIndex();
    __mark('serveUi');
}

/**
 * Tasks that need to be run after the server starts listening.
 * @param {import('./server-startup.js').ServerStartupResult} result The result of the server startup
 * @returns {Promise<void>}
 */
async function postSetupTasks(result) {
    const browserLaunchHostname = await cliArgs.getBrowserLaunchHostname(result);
    const browserLaunchUrl = cliArgs.getBrowserLaunchUrl(browserLaunchHostname);
    const browserLaunchApp = String(getConfigValue('browserLaunch.browser', 'default') ?? '');

    if (cliArgs.browserLaunchEnabled && wasBrowserRecentlyConnected()) {
        console.log('browser tab already connected or reconnecting; not opening a new one');
    } else if (cliArgs.browserLaunchEnabled) {
        try {
            // TODO: This should be converted to a regular import when support for Node 18 is dropped
            const openModule = await import('open');
            const { default: open, apps } = openModule;

            function getBrowsers() {
                const isAndroid = process.platform === 'android';
                if (isAndroid) {
                    return {};
                }
                return {
                    'firefox': apps.firefox,
                    'chrome': apps.chrome,
                    'edge': apps.edge,
                    'brave': apps.brave,
                };
            }

            const validBrowsers = getBrowsers();
            const appName = validBrowsers[browserLaunchApp.trim().toLowerCase()];
            const openOptions = appName ? { app: { name: appName } } : {};

            console.log(`Launching in a browser: ${browserLaunchApp}...`);
            await open(browserLaunchUrl.toString(), openOptions);
        } catch (error) {
            console.error('Failed to launch the browser. Open the URL manually.', error);
        }
    }

    if (cliArgs.heartbeatInterval > 0) {
        // Convert seconds to milliseconds for the timer
        const intervalMs = cliArgs.heartbeatInterval * 1000;
        const heartbeatPath = path.join(globalThis.DATA_ROOT, 'heartbeat.json');

        console.log(`Heartbeat enabled. Updating ${color.green(heartbeatPath)} every ${cliArgs.heartbeatInterval} seconds`);

        const writeHeartbeat = () => {
            try {
                fs.writeFileSync(heartbeatPath, JSON.stringify({ timestamp: Date.now() }));
            } catch (err) {
                console.error(`Failed to write heartbeat file at ${color.green(heartbeatPath)}:`, err.message);
            }
        };

        // Write immediately
        writeHeartbeat();

        // Loop using the converted milliseconds
        setInterval(writeHeartbeat, intervalMs).unref();
    }

    setWindowTitle('SillyTavern WebServer');

    let logListen = 'SillyTavern is listening on';

    if (result.useIPv6 && !result.v6Failed) {
        logListen += color.green(
            ' IPv6: ' + cliArgs.getIPv6ListenUrl().host,
        );
    }

    if (result.useIPv4 && !result.v4Failed) {
        logListen += color.green(
            ' IPv4: ' + cliArgs.getIPv4ListenUrl().host,
        );
    }

    const goToLog = `Go to: ${color.blue(browserLaunchUrl)} to open SillyTavern`;
    const plainGoToLog = removeColorFormatting(goToLog);

    console.log(logListen);
    if (cliArgs.listen) {
        console.log();
        console.log('To limit connections to internal localhost only ([::1] or 127.0.0.1), change the setting in config.yaml to "listen: false".');
        console.log('Check the "access.log" file in the data directory to inspect incoming connections:', color.green(getAccessLogPath()));
    }
    console.log('\n' + getSeparator(plainGoToLog.length) + '\n');
    console.log(goToLog);
    console.log('\n' + getSeparator(plainGoToLog.length) + '\n');

    setupLogLevel();
    serverEvents.emit(EVENT_NAMES.SERVER_STARTED, { url: browserLaunchUrl });

    resumeAccounts(await getUserDirectoriesList())
        .catch(err => console.error(color.red('[user-stores] resumeAccounts failed:'), err));
}

async function loadStoreEngine() {
    try {
        if (!process.env.ST_ENGINE_PATH) await ensureEngine();
        loadEngine();
        setStoreEngine(getEngine);
    } catch (err) {
        if (!(err instanceof EngineFetchError || err instanceof EngineLoadError)) throw err;
        console.error(color.red(err.message));
        startProblem = engineProblem(err);
        await verifySecuritySettings();
        await new ServerStartup(app, cliArgs).start();
        console.error('The page says the same until the server is started with an engine.');
        return new Promise(() => {});
    }
}

/**
 * Registers a not-found error response if a not-found error page exists. Should only be called after all other middlewares have been registered.
 */
function apply404Middleware() {
    const notFoundWebpage = safeReadFileSync(path.join(globalThis.DATA_ROOT, '_errors', 'url-not-found.html')) ?? '';
    app.use((req, res) => {
        res.status(404).send(notFoundWebpage);
    });
}

/**
 * Sets the DNS resolution order based on the command line arguments.
 */
function setDnsResolutionOrder() {
    try {
        if (cliArgs.dnsPreferIPv6) {
            dns.setDefaultResultOrder('ipv6first');
            console.log('Preferring IPv6 for DNS resolution');
        } else {
            dns.setDefaultResultOrder('ipv4first');
            console.log('Preferring IPv4 for DNS resolution');
        }
    } catch (error) {
        console.warn('Failed to set DNS resolution order. Possibly unsupported in this Node version.');
    }
}

// FIXME: Bun exits while a WebAssembly.compileStreaming is pending, since it holds no event loop ref
// (https://github.com/oven-sh/bun/issues/25145, fixed by https://github.com/oven-sh/bun/pull/47552); startup decodes
// images with such modules before anything else keeps the process alive. Remove this once the Bun release in use
// includes the fix.
const startupHold = setInterval(() => {}, 2 ** 30);

// User storage module needs to be initialized before starting the server
initUserStorage(globalThis.DATA_ROOT)
    .then(setDnsResolutionOrder)
    .then(ensurePublicDirectoriesExist)
    .then(loadStoreEngine)
    .then(migrateUserData)
    .then(migrateSystemPrompts)
    .then(migratePublicOverrides)
    .then(verifySecuritySettings)
    .then(preSetupTasks)
    .then(apply404Middleware)
    .then(() => new ServerStartup(app, cliArgs).start())
    .then(postSetupTasks)
    .finally(() => clearInterval(startupHold));
