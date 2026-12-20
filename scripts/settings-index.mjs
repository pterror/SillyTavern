import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as espree from 'espree';

import { cacheArgument, fileCache, noFileCache } from './file-cache.mjs';
import { jsFiles } from './public-exports.mjs';

const HELPER = 'packages/features/settings/setting.js';
export const INDEX = 'packages/features/settings/settings-index.js';
// The `PageTag` type, from HELPER's `PAGE_TAGS`; settings-index.d.ts re-exports it.
export const PAGE_TAG_TYPE = 'packages/features/settings/page-tags.d.ts';
const ROOTS = ['packages', 'public', 'src'];
// Tables in public/ the index re-exports, so packages read them through the one module allowed to leave the package.
export const TABLES = {
    'public/scripts/upstream-paths.js': ['PAGE_PATHS', 'PAGE_DEFAULTS'],
    'public/scripts/drawer-fields.js': ['DRAWER_FIELDS', 'DRAWER_GROUPS'],
};

/**
 * @typedef {object} Declarations
 * @property {boolean} declares imports HELPER; a settings.js that doesn't (e.g. an endpoint's) isn't a declaration
 *   module
 * @property {string[]} names exported constants, in source order
 * @property {string[]} others other exports and non-HELPER imports; declaration modules must have none, since the
 *   page loads them as served and the server loads them before anything else
 */

/**
 * @param {string} file repository-relative path
 * @param {string} source
 * @returns {Declarations}
 */
function declarationsOf(file, source) {
    const ast = espree.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    /** @type {Declarations} */
    const found = { declares: false, names: [], others: [] };
    for (const node of /** @type {any[]} */ (ast.body)) {
        if (node.type === 'ImportDeclaration') {
            if (path.posix.resolve(`/${path.posix.dirname(file)}`, node.source.value) === `/${HELPER}`) found.declares = true;
            else found.others.push(source.slice(node.start, node.end));
        } else if (node.type === 'ExportNamedDeclaration' && node.declaration?.type === 'VariableDeclaration' && node.declaration.kind === 'const') {
            for (const declarator of node.declaration.declarations) {
                if (declarator.id.type === 'Identifier') found.names.push(declarator.id.name);
                else found.others.push(source.slice(declarator.id.start, declarator.id.end));
            }
        } else if (node.type.startsWith('Export')) {
            found.others.push(source.slice(node.start, node.end).split('\n')[0]);
        }
    }
    return found;
}

/**
 * `settings.js` files that import HELPER, sorted by path, with their exports in order.
 * @param {string} root
 * @param {{ cache?: string|null, files?: import('./file-cache.mjs').Files }} [options]
 * @returns {{ modules: { file: string, names: string[] }[], problems: string[] }}
 */
export function declarationModules(root, { cache = null, files } = {}) {
    const read = files?.read ?? (file => fs.readFileSync(file, 'utf8'));
    const derived = cache ? fileCache(cache, `${read(fileURLToPath(import.meta.url))}\0${espree.version}`) : noFileCache();
    const relative = (/** @type {string} */ file) => path.relative(root, file).split(path.sep).join('/');
    /** @type {{ file: string, names: string[] }[]} */
    const modules = [];
    /** @type {string[]} */
    const problems = [];
    const candidates = ROOTS.flatMap(dir => jsFiles(path.join(root, dir), files)).map(relative).filter(file => path.posix.basename(file) === 'settings.js').sort();
    for (const file of candidates) {
        // Cache key includes the path: HELPER resolution depends on the importing file's location.
        const found = derived.derive(file, `${file}\0${read(path.join(root, file))}`, keyed => declarationsOf(file, keyed.slice(file.length + 1)));
        if (!found.declares) continue;
        for (const other of found.others) problems.push(`${file}: no declaration: ${other}`);
        modules.push({ file, names: found.names });
    }
    derived.prune();
    return { modules, problems };
}

/**
 * One item per line, matching the packages' formatter for lists that don't fit.
 * @param {string} prefix
 * @param {readonly string[]} items
 * @param {string} suffix
 */
const wrapped = (prefix, items, suffix) => [prefix, ...items.map(item => `    ${item},`), suffix].join('\n');

/**
 * Generates INDEX.
 * @param {{ file: string, names: string[] }[]} modules
 * @returns {string}
 */
export function indexText(modules) {
    const from = path.posix.dirname(INDEX);
    const alias = (/** @type {string} */ file) => `${path.posix.dirname(file).replace(/[^A-Za-z0-9]+/g, '_')}_settings`;
    const imports = modules.map(({ file }) => {
        const specifier = path.posix.relative(from, file);
        return `import * as ${alias(file)} from '${specifier.startsWith('.') ? specifier : `./${specifier}`}';`;
    });
    const declarations = modules.flatMap(({ file, names }) => names.map(name => `${alias(file)}.${name}`));
    const specifierOf = (/** @type {string} */ file) => path.posix.relative(from, file);
    const tables = Object.entries(TABLES).map(([file, names]) => `export { ${names.join(', ')} } from '${specifierOf(file)}';`);
    return [
        '// Generated by scripts/settings-index.mjs; rerun it after changing any settings.js that imports setting.js.',
        '// Modules are sorted by path, declarations in source order; that order sets SETTINGS and PLACES.',
        `import { collect } from './${path.posix.basename(HELPER)}';`,
        ...imports,
        '',
        wrapped('export const { SETTINGS, PLACES } = collect([', declarations, ']);'),
        '',
        `export { BACKENDS, PAGE_TAGS, TAGS } from './${path.posix.basename(HELPER)}';`,
        ...tables,
        '',
        '// Paths the server serves these modules and tables to the page at.',
        wrapped('export const MODULES = Object.freeze([', [...modules.map(({ file }) => file), ...Object.keys(TABLES)].map(file => `'${file}'`), ']);'),
        '',
    ].join('\n');
}

/**
 * Generates PAGE_TAG_TYPE.
 * @param {readonly string[]} tags HELPER's `PAGE_TAGS`
 * @returns {string}
 */
export function pageTagTypeText(tags) {
    return [
        '// Generated by scripts/settings-index.mjs from setting.js PAGE_TAGS; rerun it after changing them.',
        'export type PageTag =',
        ...tags.map((tag, i) => `    | '${tag}'${i === tags.length - 1 ? ';' : ''}`),
        '',
    ].join('\n');
}

/**
 * Generated INDEX text plus problem lines.
 * @param {string} root
 * @param {{ cache?: string|null, files?: import('./file-cache.mjs').Files }} [options]
 * @returns {{ text: string, problems: string[] }}
 */
export function settingsIndex(root, options) {
    const { modules, problems } = declarationModules(root, options);
    return { text: indexText(modules), problems };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { cache, rest } = cacheArgument(process.argv.slice(2));
    const check = rest.includes('--check');
    const root = path.resolve(rest.find(arg => arg !== '--check') ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
    const { text, problems } = settingsIndex(root, { cache });
    const { PAGE_TAGS } = await import(pathToFileURL(path.join(root, HELPER)).href);
    if (problems.length) console.error(problems.join('\n'));
    let stale = false;
    for (const [file, generated] of [[INDEX, text], [PAGE_TAG_TYPE, pageTagTypeText(PAGE_TAGS)]]) {
        const target = path.join(root, file);
        const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
        if (current === generated) continue;
        stale = true;
        if (check) console.error(`${file} is out of date; run 'bun scripts/settings-index.mjs'`);
        else fs.writeFileSync(target, generated);
    }
    if (problems.length || (check && stale)) process.exitCode = 1;
}
