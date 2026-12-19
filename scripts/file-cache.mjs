import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Caches values computed from a file's text alone, keyed by a hash of extension and text. `version` must cover
 * everything else the value depends on (the deriving code, the parser version); other versions' entries are deleted.
 * @template T
 * @param {string} directory
 * @param {string} version
 * @returns {{ derive: (file: string, source: string, compute: (source: string) => T) => T, prune: () => void }}
 */
export function fileCache(directory, version) {
    const root = path.join(directory, crypto.createHash('sha256').update(version).digest('hex').slice(0, 16));
    fs.mkdirSync(root, { recursive: true });
    for (const other of fs.readdirSync(directory)) {
        if (path.join(directory, other) !== root) fs.rmSync(path.join(directory, other), { recursive: true, force: true });
    }
    const stored = new Set(fs.readdirSync(root));
    const used = new Set();
    return {
        derive(file, source, compute) {
            const key = crypto.createHash('sha256').update(path.extname(file)).update('\0').update(source).digest('hex');
            used.add(key);
            if (stored.has(key)) return JSON.parse(fs.readFileSync(path.join(root, key), 'utf8'));
            const value = compute(source);
            const temporary = path.join(root, `${key}.${process.pid}`);
            fs.writeFileSync(temporary, JSON.stringify(value));
            fs.renameSync(temporary, path.join(root, key));
            stored.add(key);
            return value;
        },
        prune() {
            for (const key of stored) if (!used.has(key)) fs.rmSync(path.join(root, key), { force: true });
        },
    };
}

/**
 * @template T
 * @returns {{ derive: (file: string, source: string, compute: (source: string) => T) => T, prune: () => void }}
 */
export function noFileCache() {
    return { derive: (file, source, compute) => compute(source), prune() {} };
}

/**
 * File source for scripts: the work tree by default, or a commit's tree.
 * @typedef {object} Files
 * @property {(directory: string) => string[]} list all files under the directory, absolute paths
 * @property {(file: string) => string} read
 * @property {(file: string) => boolean} exists file or directory
 */

/**
 * @param {string[]} argv
 * @returns {{ cache: string | null, rest: string[] }}
 */
export function cacheArgument(argv) {
    const at = argv.indexOf('--cache');
    if (at === -1) return { cache: null, rest: argv };
    return { cache: argv[at + 1], rest: [...argv.slice(0, at), ...argv.slice(at + 2)] };
}
