import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import * as espree from 'espree';

import { cacheArgument, fileCache, noFileCache } from './file-cache.mjs';
import { jsFiles } from './public-exports.mjs';
import { INDEX, TABLES, declarationModules } from './settings-index.mjs';

// Checks setting declarations against code:
// - `undeclared`: an access to a CONTAINERS path (`power_user.x` or the string `'power_user.x'`) outside
//   UPSTREAM_READERS that no declaration's `page` covers (equal, ancestor or descendant) and that isn't in
//   REMOVED_SETTING_PATHS.
// - `unread`: a declaration whose export isn't imported, whose page paths aren't accessed and whose name isn't
//   written anywhere outside its module, unless the new page puts it into effect (`isApplied` in
//   packages/features/settings/applied.ts).
// Existing violations are in BASELINE, which may only shrink; `--update` rewrites it.
// Scans JavaScript under public/ and src/, not the packages' TypeScript.

export const BASELINE = '.settings-access-baseline';

/**
 * These use upstream keys (removed or renamed settings), so their accesses aren't checked. The tables name every
 * setting they map, which doesn't read it.
 */
const UPSTREAM_READERS = new Set(['src/settings-model/settings-compat.js', 'src/upstream-import.js', 'src/settings-model/upstream-files.js', ...Object.keys(TABLES)]);

/** Identifier in code -> container name. */
const CONTAINERS = new Map([
    ['power_user', 'power_user'], ['oai_settings', 'oai_settings'], ['textgenerationwebui_settings', 'textgenerationwebui_settings'],
    ['textgen_settings', 'textgenerationwebui_settings'], ['nai_settings', 'nai_settings'], ['kai_settings', 'kai_settings'],
    ['world_info_settings', 'world_info_settings'], ['horde_settings', 'horde_settings'],
]);

/**
 * @param {any} node
 * @param {(node: any) => void} visit
 */
function walk(node, visit) {
    if (!node || typeof node.type !== 'string') return;
    visit(node);
    for (const value of Object.values(node)) {
        if (Array.isArray(value)) for (const child of value) walk(child, visit);
        else if (value && typeof value.type === 'string') walk(value, visit);
    }
}

/**
 * @typedef {object} Uses
 * @property {string[]} paths container paths accessed as members or strings
 * @property {string[]} strings other string literals
 * @property {[string, string][]} imports [specifier, imported name], `*` for namespace imports
 */

/**
 * @param {string} source
 * @returns {Uses | null} null if it doesn't parse as a module
 */
function usesOf(source) {
    let ast;
    try {
        ast = espree.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    } catch {
        return null;
    }
    /** @type {Set<string>} */
    const paths = new Set();
    /** @type {Set<string>} */
    const strings = new Set();
    /** @type {[string, string][]} */
    const imports = [];
    walk(ast, (node) => {
        if (node.type === 'ImportDeclaration') {
            for (const specifier of node.specifiers) {
                imports.push([node.source.value, specifier.type === 'ImportSpecifier' ? (specifier.imported.name ?? specifier.imported.value) : '*']);
            }
        } else if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') {
            const object = node.object;
            const holder = object.type === 'Identifier' ? object.name : object.type === 'MemberExpression' && !object.computed ? object.property.name : null;
            if (holder !== null && CONTAINERS.has(holder)) paths.add(`${CONTAINERS.get(holder)}.${node.property.name}`);
        } else if (node.type === 'Literal' && typeof node.value === 'string') {
            const at = /^([a-z_]+)\.([A-Za-z_][\w.]*)$/.exec(node.value);
            if (at && CONTAINERS.has(at[1])) paths.add(`${CONTAINERS.get(at[1])}.${at[2]}`);
            else strings.add(node.value);
        }
    });
    return { paths: [...paths], strings: [...strings], imports };
}

/**
 * Baseline lines: `undeclared\t<path>` and `unread\t<name>`.
 * @param {string} root
 * @param {{ cache?: string|null, files?: import('./file-cache.mjs').Files }} [options]
 * @returns {Promise<string[]>}
 */
export async function settingsAccessProblems(root, options = {}) {
    const read = options.files?.read ?? (file => fs.readFileSync(file, 'utf8'));
    const derived = options.cache ? fileCache(options.cache, `${read(fileURLToPath(import.meta.url))}\0${espree.version}`) : noFileCache();
    const { modules } = declarationModules(root, options);
    const declarationFiles = new Set(modules.map(({ file }) => file));
    const { SETTINGS, PAGE_PATHS } = await import(path.join(root, INDEX));
    const { REMOVED_SETTING_PATHS } = await import(path.join(root, 'src/settings-model/settings-compat.js'));

    const { isApplied } = await import(path.join(root, 'packages/features/settings/applied.ts'));

    /** @type {Map<string, Map<string, string>>} module -> setting name -> export name */
    const exportsOf = new Map();
    for (const { file } of modules) {
        const exported = await import(path.join(root, file));
        const names = new Map();
        for (const [name, value] of Object.entries(exported)) {
            for (const declaration of [value].flat()) if (declaration.kind === 'setting') names.set(declaration.name, name);
        }
        exportsOf.set(file, names);
    }

    const relative = (/** @type {string} */ file) => path.relative(root, file).split(path.sep).join('/');
    const files = ['public', 'src'].flatMap(dir => jsFiles(path.join(root, dir), options.files)).map(relative)
        .filter(file => !declarationFiles.has(file) && file !== INDEX && !UPSTREAM_READERS.has(file) && !file.startsWith('public/scripts/extensions/third-party/') && !/\.test\.m?js$/.test(file));
    /** @type {Set<string>} */
    const accessed = new Set();
    /** @type {Set<string>} */
    const written = new Set();
    /** @type {Set<string>} `<module>\t<export>` */
    const imported = new Set();
    for (const file of files) {
        const uses = derived.derive(file, read(path.join(root, file)), usesOf);
        if (!uses) continue;
        for (const at of uses.paths) accessed.add(at);
        for (const text of uses.strings) written.add(text);
        for (const [specifier, name] of uses.imports) {
            if (!specifier.startsWith('.') && !specifier.startsWith('/')) continue;
            const target = specifier.startsWith('/') ? `public${specifier}` : path.posix.join(path.posix.dirname(file), specifier);
            if (declarationFiles.has(target)) imported.add(`${target}\t${name}`);
        }
    }
    derived.prune();

    const declared = Object.values(PAGE_PATHS).flat();
    const allowed = [...declared, ...REMOVED_SETTING_PATHS];
    const near = (/** @type {string} */ a, /** @type {string} */ b) => a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);
    const problems = [...accessed].filter(at => !allowed.some(path => near(at, path))).map(at => `undeclared\t${at}`);
    for (const name of Object.keys(SETTINGS)) {
        const file = modules.find(module => exportsOf.get(module.file)?.has(name))?.file;
        const exportName = file === undefined ? undefined : exportsOf.get(file)?.get(name);
        const isRead = isApplied(name) || (file !== undefined && (imported.has(`${file}\t${exportName}`) || imported.has(`${file}\t*`)))
            || written.has(name) || (PAGE_PATHS[name] ?? []).some(page => [...accessed].some(at => near(at, page)));
        if (!isRead) problems.push(`unread\t${name}`);
    }
    return problems.sort();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { cache, rest } = cacheArgument(process.argv.slice(2));
    const update = rest.includes('--update');
    const root = path.resolve(rest.find(arg => arg !== '--update') ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
    const problems = await settingsAccessProblems(root, { cache });
    const baselineFile = path.join(root, BASELINE);
    if (update) {
        fs.writeFileSync(baselineFile, problems.map(line => `${line}\n`).join(''));
    } else {
        const baseline = fs.existsSync(baselineFile) ? fs.readFileSync(baselineFile, 'utf8').split('\n').filter(Boolean) : [];
        const added = problems.filter(line => !baseline.includes(line));
        const gone = baseline.filter(line => !problems.includes(line));
        if (added.length) console.error(`settings undeclared or unread, not in ${BASELINE}:\n${added.map(line => `  ${line.replace('\t', ': ')}`).join('\n')}`);
        if (gone.length) console.error(`${BASELINE} has fixed entries; run 'bun scripts/settings-access.mjs --update':\n${gone.map(line => `  ${line.replace('\t', ': ')}`).join('\n')}`);
        if (added.length || gone.length) process.exitCode = 1;
    }
}
