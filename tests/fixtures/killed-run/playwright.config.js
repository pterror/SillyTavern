import { defineConfig } from '@playwright/test';
import { closeRunRoot, openRunRoot } from '../../util/temp-run-root.js';

const runRoot = openRunRoot('e2e');
process.on('exit', () => closeRunRoot(runRoot));

export default defineConfig({
    testDir: '.',
    testMatch: 'playwright-*.fixture.js',
    workers: 2,
    fullyParallel: true,
    reporter: 'dot',
});
