#!/usr/bin/env node
// One command for every user under data/ whose store convert-settings-statements.mjs converted: runs the one-off
// scripts after it, in the order each needs. convert-logit-bias-and-last-opened.mjs makes the logit bias presets, which
// the chat completion presets made next switch on. restore-theme-choices.mjs makes a preset of every theme, sampler
// preset, template and connection profile the store kept before presets (and of each file set aside of which it kept
// none), switches on those each level chose, and takes back the theme colors the page pinned at their defaults.
// convert-setting-values.mjs then states every value in the app's form. Each changes nothing already done, so it is
// safe after any of them ran, in any order, and run again. Each refuses while a process (the server) holds a store
// open; this stops at the first that refuses or fails. Each prints its changes one per line, by setting and preset
// name, never a value; where none prints one, this prints "nothing to do". ST_DATA_ROOT names another data folder, for
// tests.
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
