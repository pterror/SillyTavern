import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { testCacheDir } from './util/temp-run-root.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The page build of the repo's own folder is the one a running server serves; a test server builds its own.
const uiDist = testCacheDir('e2e-ui');
const loopbackOnly = path.join(path.dirname(fileURLToPath(import.meta.url)), 'e2e-loopback-only.js');

/**
 * @param {string} dataRoot
 * @returns {string} the file a test server writes each outgoing request it refused to (`e2e-loopback-only.js`)
 */
export function rejectedLogOf(dataRoot) {
    return path.join(dataRoot, 'rejected-outgoing.log');
}

/** @returns {Promise<number>} */
function getFreePort() {
    return new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once('error', reject);
        probe.listen(0, '127.0.0.1', () => {
            const { port } = /** @type {net.AddressInfo} */ (probe.address());
            probe.close(() => resolve(port));
        });
    });
}

/**
 * @param {string} dataRoot
 * @param {{ accounts?: boolean, port?: number }} [options] `accounts`: with user accounts on, each request is served as
 *   the account its session logged into; `port`: the port to serve on, for a server started again at the same address
 *   (a free one when not given)
 * @returns {Promise<{ baseURL: string, port: number, stop: () => Promise<void> }>}
 */
export async function startServer(dataRoot, { accounts = false, port: given } = {}) {
    const port = given ?? await getFreePort();
    const server = spawn(process.execPath, [
        '--import', pathToFileURL(loopbackOnly).href,
        'server.js',
        // Relative, as the default config's `./data` is.
        '--dataRoot', path.relative(repoRoot, dataRoot),
        '--configPath', path.join(dataRoot, 'config.yaml'),
        '--port', String(port),
        '--listen', 'false',
        '--browserLaunchEnabled', 'false',
    ], { cwd: repoRoot, stdio: 'inherit', env: { ...process.env, ST_UI_DIST: uiDist, ST_E2E_REJECTED_LOG: rejectedLogOf(dataRoot), SILLYTAVERN_ENABLEUSERACCOUNTS: String(accounts) } });
    const exited = new Promise(resolve => server.once('exit', resolve));
    const isRunning = () => server.exitCode === null && server.signalCode === null;
    const stop = async () => {
        if (isRunning()) {
            server.kill('SIGTERM');
        }
        await exited;
    };

    const baseURL = `http://127.0.0.1:${port}`;
    try {
        while (true) {
            if (!isRunning()) {
                throw new Error(`server.js exited before answering (code ${server.exitCode}, signal ${server.signalCode})`);
            }
            try {
                await fetch(`${baseURL}/`, { redirect: 'manual' });
                break;
            } catch {
                await new Promise(resolve => setTimeout(resolve, 100));
            }
        }
    } catch (error) {
        await stop();
        throw error;
    }
    return { baseURL, port, stop };
}
