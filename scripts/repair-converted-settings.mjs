#!/usr/bin/env node
// Runs the post-conversion repairs for every store convert-settings-statements.mjs converted, in dependency order:
// 1. convert-logit-bias-and-last-opened.mjs: makes the bias presets that step 2's chat completion presets switch on.
// 2. restore-theme-choices.mjs: makes presets of pre-preset records and re-applies choices.
// 3. convert-setting-values.mjs: converts values to app forms.
// Each step is idempotent and refuses while the server holds a store; this stops at the first failure. Steps print
// one change per line (never values); "nothing to do" if none printed anything. ST_DATA_ROOT overrides data/ (tests).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataRoot = process.env.ST_DATA_ROOT ?? path.join(ROOT, 'data');
const STEPS = ['convert-logit-bias-and-last-opened.mjs', 'restore-theme-choices.mjs', 'convert-setting-values.mjs'];

let changed = false;
for (const step of STEPS) {
    const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts', step), '--data-root', dataRoot], { stdio: ['inherit', 'pipe', 'inherit'], cwd: ROOT });
    process.stdout.write(run.stdout ?? '');
    if (run.stdout?.length) changed = true;
    if (run.status !== 0) {
        console.error(`error: ${step} exited ${run.status ?? run.signal}`);
        process.exit(run.status ?? 1);
    }
}
if (!changed) console.log('nothing to do');
