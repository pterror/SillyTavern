#!/usr/bin/env node
// One-off: gives secrets that upstream left unnamed readable labels (secretLabelOf).
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE = `Usage: bun scripts/convert-secret-labels.mjs --data-root <data folder> [--user <handle>] [--dry-run]
In each user folder with a secrets.json (or only --user), relabels each secret whose label names nothing: missing or
empty, "Unlabeled", its id, or its key's name (api_key_openai, as upstream's flat-secrets migration labeled keys). The
new label is the service's name and the value's last 3 characters ("OpenAI ••• abc"; no characters for values of 10 or
fewer). Values and ids are kept. Idempotent. Prints each relabeled secret by key and new label (never its id or value),
then per user the count or "nothing to convert".
Stop the server first.`;

const { values: args } = parseArgs({ options: { 'data-root': { type: 'string' }, user: { type: 'string' }, 'dry-run': { type: 'boolean' }, help: { type: 'boolean' } } });
if (args.help || !args['data-root']) {
    console.log(USAGE);
    process.exit(args.help ? 0 : 1);
}
const dataRoot = path.resolve(args['data-root']);
const dry = args['dry-run'] === true;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

const { setConfigFilePath } = await import('../src/util.js');
setConfigFilePath(path.join(ROOT, 'default', 'config.yaml'));
const { SECRETS_FILE, SECRET_KEYS, SecretManager, hasOwnLabel, secretLabelOf } = await import('../src/endpoints/secrets.js');

const q = JSON.stringify;

/**
 * @param {string} root the user's folder
 * @param {(line: string) => void} say prints a change
 * @returns {number} secrets relabeled (with `dry`, that would be)
 */
function convert(root, say) {
    const manager = new SecretManager(/** @type {any} */ ({ root }));
    const secrets = manager.getAllSecrets();
    let count = 0;
    for (const [key, list] of Object.entries(secrets)) {
        if (key === SECRET_KEYS._MIGRATED || !Array.isArray(list)) continue;
        for (const secret of list) {
            if (!secret || typeof secret.id !== 'string' || hasOwnLabel(key, secret)) continue;
            secret.label = secretLabelOf(key, secret);
            count++;
            say(`${dry ? 'would relabel' : 'relabeled'} ${key} secret as ${q(secret.label)}`);
        }
    }
    if (count > 0 && !dry) manager._writeSecretsFile(secrets);
    return count;
}

const handles = (args.user ? [args.user] : fs.existsSync(dataRoot) ? fs.readdirSync(dataRoot) : []).filter(handle => fs.existsSync(path.join(dataRoot, handle, SECRETS_FILE))).sort();
if (!handles.length) {
    console.error(`error: no ${SECRETS_FILE} under ${q(dataRoot)}`);
    process.exit(1);
}
for (const handle of handles) {
    // Prefix lines with the handle when there are several users, like grep with several files.
    const say = (/** @type {string} */ line) => console.log(handles.length > 1 ? `${handle}: ${line}` : line);
    const count = convert(path.join(dataRoot, handle), say);
    say(count === 0 ? 'nothing to convert' : `${dry ? 'would relabel' : 'relabeled'} ${count} secret(s)`);
}
