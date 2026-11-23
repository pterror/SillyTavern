import { afterAll, describe, expect, test } from '@jest/globals';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isWithin, testTmpdir } from './util/temp-run-root.js';

const testsDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.dirname(testsDir);
const fixtures = path.join(testsDir, 'fixtures', 'killed-run');
const out = fs.mkdtempSync(path.join(testTmpdir(), 'killed-run-'));
afterAll(() => fs.rmSync(out, { recursive: true, force: true }));

/**
 * @returns {NodeJS.ProcessEnv}
 */
function outsideAnyRun() {
    const env = { ...process.env, ST_TEST_KILLED_OUT: out };
    delete env.ST_TEST_RUN_ROOT;
    delete env.NODE_OPTIONS;
    delete env.JEST_WORKER_ID;
    return env;
}

/**
 * @param {number} pid
 * @returns {boolean}
 */
function running(pid) {
    try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
        return stat.slice(stat.lastIndexOf(')') + 2)[0] !== 'Z';
    } catch {
        return false;
    }
}

/**
 * @param {string} what
 * @param {() => boolean} done
 */
async function eventually(what, done) {
    const until = Date.now() + 60_000;
    while (!done()) {
        if (Date.now() > until) throw new Error(`timed out: ${what}`);
        await new Promise(resolve => setTimeout(resolve, 50));
    }
}

/**
 * @param {string} name
 * @returns {Promise<{ runRoot: string, dir: string, parent: number, pids: number[] }>}
 */
async function told(name) {
    const file = path.join(out, `${name}.json`);
    await eventually(`${name} told its run`, () => fs.existsSync(file));
    const { runRoot, dir, parent, pids, waitedPidFile } = JSON.parse(fs.readFileSync(file, 'utf8'));
    await eventually(`${name}'s waited child told its pid`, () => fs.existsSync(waitedPidFile) && fs.readFileSync(waitedPidFile, 'utf8') !== '');
    return { runRoot, dir, parent, pids: [...pids, Number(fs.readFileSync(waitedPidFile, 'utf8'))] };
}

function startNextRun() {
    const next = spawn(process.execPath, [
        '--input-type=module', '-e',
        `import { closeRunRoot, openRunRoot } from ${JSON.stringify(path.join(testsDir, 'util', 'temp-run-root.js'))}; closeRunRoot(openRunRoot('next'));`,
    ], { env: outsideAnyRun(), stdio: 'inherit' });
    return new Promise((resolve, reject) => next.once('exit', code => (code === 0 ? resolve(undefined) : reject(new Error(`the next run exited ${code}`)))));
}

/**
 * @param {string[]} args the suite's command line after node
 * @param {string[]} names the fixtures the suite runs
 * @param {boolean} [startedByCli] whether the command is a CLI that starts the runner, which the fixtures' parent is
 */
async function killPartway(args, names, startedByCli = false) {
    const suite = spawn(process.execPath, args, { cwd: testsDir, env: outsideAnyRun(), stdio: 'ignore' });
    const exited = new Promise(resolve => suite.once('exit', resolve));
    try {
        const runs = await Promise.all(names.map(told));
        const runRoot = runs[0].runRoot;
        expect(runs.every(run => run.runRoot === runRoot)).toBe(true);
        expect(runRoot).not.toBe(testTmpdir());
        expect(runs.every(run => isWithin(runRoot, run.dir))).toBe(true);
        const pids = runs.flatMap(run => run.pids);
        expect(pids.every(running)).toBe(true);

        const runner = startedByCli ? runs[0].parent : /** @type {number} */ (suite.pid);
        expect(path.basename(runRoot).startsWith(`st-test-run-${runner}-`)).toBe(true);
        process.kill(runner, 'SIGKILL');
        await exited;
        await eventually('every process of the killed run died with it', () => !pids.some(running));
        expect(fs.existsSync(runRoot)).toBe(true);

        await startNextRun();
        expect(fs.existsSync(runRoot)).toBe(false);
    } finally {
        suite.kill('SIGKILL');
    }
}

(process.platform === 'linux' ? describe : describe.skip)('a suite killed with SIGKILL partway', () => {
    test('node --test: leaves no directory and no process once the next run starts', async () => {
        await expect(killPartway([
            '--require', path.join(testsDir, 'util', 'node-test-runner-root.cjs'),
            '--import', path.join(testsDir, 'util', 'node-test-temp-root.js'),
            '--test', path.join(fixtures, 'node.fixture.js'),
        ], ['node'])).resolves.toBeUndefined();
    }, 120_000);

    test('jest: leaves no directory and no process once the next run starts', async () => {
        await expect(killPartway([
            '--experimental-vm-modules', path.join(testsDir, 'node_modules', 'jest', 'bin', 'jest.js'),
            '--config', path.join(testsDir, 'jest.config.json'), '--maxWorkers=2',
            '--testMatch', '**/fixtures/killed-run/jest-*.fixture.js',
        ], ['jest-a', 'jest-b'])).resolves.toBeUndefined();
    }, 120_000);

    test('playwright: leaves no directory and no process once the next run starts', async () => {
        await expect(killPartway([
            path.join(testsDir, 'node_modules', '@playwright', 'test', 'cli.js'), 'test',
            '--config', path.join(fixtures, 'playwright.config.js'),
        ], ['playwright-a', 'playwright-b'])).resolves.toBeUndefined();
    }, 120_000);

    test('vitest: leaves no directory and no process once the next run starts', async () => {
        await expect(killPartway([
            path.join(repoRoot, 'node_modules', 'vite-plus', 'bin', 'vp'), 'test', 'run',
            '--config', path.join(fixtures, 'vitest.config.js'),
        ], ['vitest-a', 'vitest-b'], true)).resolves.toBeUndefined();
    }, 120_000);

    test('the next run kills a process left of a dead run, and removes its root', async () => {
        const gone = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
        await new Promise(resolve => gone.once('exit', resolve));
        const deadRoot = fs.mkdtempSync(path.join(path.dirname(testTmpdir()), `st-test-run-${gone.pid}-1-dead-`));
        const left = spawn('sleep', ['1000'], { stdio: 'ignore', env: { ...process.env, ST_TEST_RUN_ROOT: deadRoot } });
        try {
            await eventually('the left process started', () => running(/** @type {number} */ (left.pid)));
            await startNextRun();
            expect(fs.existsSync(deadRoot)).toBe(false);
            await eventually('the left process was killed', () => !running(/** @type {number} */ (left.pid)));
        } finally {
            left.kill('SIGKILL');
            fs.rmSync(deadRoot, { recursive: true, force: true });
        }
    });
});

