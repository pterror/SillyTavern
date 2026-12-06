import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
process.env.NODE_ENV = 'production';

const INSTALLED = 'node_modules/.st-installed';

function run(command, args, options = {}) {
    const result = spawnSync(command, args, { stdio: 'inherit', ...options });
    if (result.error) console.error(result.error.message);
    if (result.signal) {
        process.kill(process.pid, result.signal);
        process.exit(1);
    }
    return result.status ?? 1;
}

/**
 * @param {boolean} includeDev
 * @returns {string} what an install depends on: the lockfile, the patches, the install settings, Bun's version and
 *   whether the dev dependencies are in
 */
function installKey(includeDev) {
    const hash = createHash('sha256');
    for (const file of ['bun.lock', 'bunfig.toml', ...readdirSync('patches').sort().map(name => `patches/${name}`)]) {
        hash.update(file).update('\0').update(readFileSync(file)).update('\0');
    }
    return hash.update(Bun.version).update(includeDev ? 'dev' : 'prod').digest('hex');
}

function install(includeDev) {
    const key = installKey(includeDev);
    if (existsSync(INSTALLED) && readFileSync(INSTALLED, 'utf8') === key) return;
    console.log('Installing Node Modules...');
    const status = run(process.execPath, ['install', '--frozen-lockfile', ...(includeDev ? [] : ['--production'])]);
    if (status !== 0) process.exit(status);
    writeFileSync(INSTALLED, key);
}

const args = process.argv.slice(2);
const { values, tokens } = parseArgs({
    args,
    options: { update: { type: 'boolean' } },
    strict: false,
    allowPositionals: true,
    tokens: true,
});
if (values.update) {
    const updateIndices = new Set(tokens.filter(token => token.kind === 'option' && token.name === 'update').map(token => token.index));
    const serverArgs = args.filter((_, index) => !updateIndices.has(index));
    console.log('Updating SillyTavern...');
    const status = run('git', ['pull', '--rebase', '--autostash']);
    if (status !== 0) process.exit(status);
    // Run the updated launcher so startup uses the code just pulled.
    process.exit(run(process.execPath, ['scripts/start.mjs', ...serverArgs]));
}

// Without a recorded Bun install, any node_modules here came from another package manager (npm, pnpm) or an
// interrupted cleanup, and is replaced by Bun's.
if (!existsSync(INSTALLED)) {
    const { workspaces } = JSON.parse(readFileSync('package.json', 'utf8'));
    const members = workspaces.packages.flatMap(pattern =>
        [...new Bun.Glob(`${pattern}/package.json`).scanSync()].map(manifest => manifest.slice(0, -'/package.json'.length)));
    for (const dir of ['.', ...members]) {
        rmSync(`${dir}/node_modules`, { recursive: true, force: true });
    }
}

// Preserve development tools explicitly installed in this checkout.
install(existsSync('node_modules/typescript') || existsSync('node_modules/eslint'));

if (run(process.execPath, ['scripts/build-ui.mjs', '--ensure']) !== 0) {
    console.log('Installing the tools to build the new page...');
    install(true);
    const status = run(process.execPath, ['scripts/build-ui.mjs', '--ensure']);
    if (status !== 0) {
        console.error('The new page could not be built; SillyTavern will not start without it.');
        process.exit(status);
    }
}

console.log('Entering SillyTavern...');
process.exit(run(process.execPath, ['server.js', ...args]));
