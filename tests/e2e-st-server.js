import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { testCacheDir } from './util/temp-run-root.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Separate page build for test servers, so they don't overwrite the build a running dev server serves.
const uiDist = testCacheDir('e2e-ui');
const loopbackOnly = path.join(path.dirname(fileURLToPath(import.meta.url)), 'e2e-loopback-only.js');

/**
 * @param {string} dataRoot
 * @returns {string} `ST_E2E_REJECTED_LOG` for a test server: where `e2e-loopback-only.js` logs refused requests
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
 * @param {{ accounts?: boolean, port?: number }} [options] `accounts`: enable user accounts
 *   (SILLYTAVERN_ENABLEUSERACCOUNTS); `port`: port to listen on, for restarting a server at the same address (default:
 *   a free port)
 * @returns {Promise<{ baseURL: string, port: number, stop: () => Promise<void> }>}
 */
export async function startServer(dataRoot, { accounts = false, port: given } = {}) {
    const port = given ?? await getFreePort();
    const server = spawn(process.execPath, [
        '--import', pathToFileURL(loopbackOnly).href,
        'server.js',
        // Relative, like the default config's `./data`.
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
                throw new Error(`server.js exited before responding (code ${server.exitCode}, signal ${server.signalCode})`);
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
