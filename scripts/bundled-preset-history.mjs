// Writes src/bundled-preset-history.json: the `contentHash` of every version of every bundled preset and theme file in
// the repository's history (all refs, deleted files included), by `<section>/<name>`. `isBundledCopy` reads it, so an
// untouched copy from an older install isn't imported as the user's preset. Run after the bundle changes:
//   bun scripts/bundled-preset-history.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { contentHash } from '../src/content-hash.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'src/bundled-preset-history.json');

/** Section of the files in each folder the bundle has had; `public/*` held them before `default/content`. */
const FOLDERS = Object.freeze({
    'default/content/presets/openai': 'preset.openai', 'public/OpenAI Settings': 'preset.openai',
    'default/content/presets/textgen': 'preset.textgenerationwebui', 'public/TextGen Settings': 'preset.textgenerationwebui',
    'default/content/presets/novel': 'preset.novel', 'public/NovelAI Settings': 'preset.novel',
    'default/content/presets/kobold': 'preset.kobold', 'public/KoboldAI Settings': 'preset.kobold',
    'default/content/presets/instruct': 'template.instruct', 'public/instruct': 'template.instruct',
    'default/content/presets/context': 'template.context', 'public/context': 'template.context',
    'default/content/presets/sysprompt': 'template.sysprompt',
    'default/content/presets/reasoning': 'template.reasoning',
    'default/content/themes': 'theme', 'public/themes': 'theme',
});
/** Upstream's KoboldAI, NovelAI and TextGen presets were `.settings` files holding JSON before they became `.json`. */
const EXTENSIONS = Object.freeze(['.json', '.settings']);

const git = (/** @type {string[]} */ args, /** @type {string | undefined} */ input = undefined) =>
    execFileSync('git', args, { cwd: root, input, maxBuffer: 1 << 30 });

/** @type {Map<string, string>} blob id -> `<section>/<name>` */
const blobs = new Map();
const raw = git(['log', '--all', '--raw', '--no-abbrev', '--no-renames', '--format=', '--', ...Object.keys(FOLDERS)]).toString();
for (const line of raw.split('\n')) {
    // `:<old mode> <new mode> <old blob> <new blob> <status>\t<path>`
    const match = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) ([A-Z])\d*\t(.+)$/.exec(line);
    if (!match || match[2] === 'D') continue;
    const [, blob, , file] = match;
    const section = FOLDERS[/** @type {keyof typeof FOLDERS} */ (path.posix.dirname(file))];
    const extension = path.posix.extname(file);
    if (!section || !EXTENSIONS.includes(extension)) continue;
    blobs.set(blob, `${section}/${path.posix.basename(file, extension)}`);
}

const ids = [...blobs.keys()];
const batch = git(['cat-file', '--batch'], ids.map(id => `${id}\n`).join(''));
/** @type {Map<string, Set<string>>} */
const hashes = new Map();
let at = 0;
for (const id of ids) {
    const header = batch.toString('utf8', at, batch.indexOf(10, at));
    const size = Number(header.split(' ')[2]);
    const start = at + header.length + 1;
    const text = batch.toString('utf8', start, start + size);
    at = start + size + 1;
    let value;
    try {
        value = JSON.parse(text);
    } catch {
        continue;
    }
    const key = /** @type {string} */ (blobs.get(id));
    if (!hashes.has(key)) hashes.set(key, new Set());
    hashes.get(key)?.add(contentHash(value));
}

const sortedHistory = Object.fromEntries([...hashes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, set]) => [key, [...set].sort()]));
fs.writeFileSync(out, `${JSON.stringify(sortedHistory, null, 4)}\n`);
console.log(`${path.relative(root, out)}: ${Object.keys(sortedHistory).length} files, ${ids.length} versions`);
