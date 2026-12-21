import { test, expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { testTmpdir } from './util/temp-run-root.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'convert-secret-labels.mjs');

/** @param {string[]} args */
function bun(args) {
    const done = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8' });
    expect(done.stderr).toBe('');
    expect(done.status).toBe(0);
    return done.stdout.trim().split('\n');
}

test('relabels secrets whose label names nothing, keeps own labels, prints no ids or values, and is idempotent', () => {
    const dataRoot = fs.mkdtempSync(path.join(testTmpdir(), 'st-convert-secret-labels-'));
    const user = path.join(dataRoot, 'u');
    fs.mkdirSync(user);
    const secrets = {
        api_key_openai: [
            { id: 'id-1', value: 'sk-openai-0123456789abc', label: 'api_key_openai' },
            { id: 'id-2', value: 'sk-openai-9876543210xyz', label: 'id-2' },
            { id: 'id-3', value: 'short', label: 'Unlabeled' },
            { id: 'id-4', value: 'sk-openai-work-key-0042', label: 'Work' },
        ],
        api_key_claude: [{ id: 'id-5', value: 'sk-ant-0123456789def' }],
        _migrated: [],
    };
    const file = path.join(user, 'secrets.json');
    fs.writeFileSync(file, JSON.stringify(secrets));

    const dry = bun(['--data-root', dataRoot, '--dry-run']);
    expect(dry.at(-1)).toBe('would relabel 4 secret(s)');
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(secrets);

    const out = bun(['--data-root', dataRoot]);
    expect(out).toEqual([
        'relabeled api_key_openai secret as "OpenAI ••• abc"',
        'relabeled api_key_openai secret as "OpenAI ••• xyz"',
        'relabeled api_key_openai secret as "OpenAI •••"',
        'relabeled api_key_claude secret as "Claude ••• def"',
        'relabeled 4 secret(s)',
    ]);
    expect(out.join('\n')).not.toMatch(/id-\d|0123456789/);
    const after = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(after.api_key_openai.map((/** @type {any} */ s) => s.label)).toEqual(['OpenAI ••• abc', 'OpenAI ••• xyz', 'OpenAI •••', 'Work']);
    expect(after.api_key_openai[0]).toMatchObject({ id: 'id-1', value: 'sk-openai-0123456789abc' });

    expect(bun(['--data-root', dataRoot])).toEqual(['nothing to convert']);
    fs.rmSync(dataRoot, { recursive: true, force: true });
});
