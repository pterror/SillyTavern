import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import * as espree from 'espree';

import { cacheArgument, fileCache, noFileCache } from './file-cache.mjs';
import { jsFiles } from './public-exports.mjs';
import { INDEX, declarationModules } from './settings-index.mjs';

// Checks settings' declarations against the code reading them (docs/design/settings.md, Schemas): every access to one
// of the page's settings containers (`power_user.x`, a string path `'power_user.x'`) is to a path a declaration's
// `page` holds (or one within or around it) or one upstream had that is gone (REMOVED_SETTING_PATHS), outside the
// modules reading upstream's files; and every declaration is read outside its module: its export imported, one of
// its page paths accessed, or its name written. What is so today and isn't allowed is listed in BASELINE, which may
// only shrink: `--update` rewrites it.
// JavaScript under public/ and src/ is read; the packages' TypeScript isn't.

export const BASELINE = '.settings-access-baseline';

/** The modules reading upstream's files, whose keys are upstream's: gone, or moved to settings of other names. */
const UPSTREAM_READERS = new Set(['src/settings-model/settings-compat.js', 'src/upstream-import.js']);

/** The page's settings containers, by the names code holds them under. */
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
 * @property {string[]} paths The container paths it accesses, as members or strings
 * @property {string[]} strings Its other string literals
 * @property {[string, string][]} imports Each specifier it imports from with a name it imports, `*` for all
 */

/**
 * @param {string} source
 * @returns {Uses | null} Null for a file that doesn't parse as a module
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
 * What the code does with settings that their declarations don't allow, as baseline lines: `undeclared\t<path>` for
 * a container path no declaration holds, `unread\t<name>` for a declaration nothing reads.
 * @param {string} root
 * @param {{ cache?: string|null, files?: import('./file-cache.mjs').Files }} [options]
 * @returns {Promise<string[]>}
 */
export async function settingsAccessProblems(root, options = {}) {
    const read = options.files?.read ?? (file => fs.readFileSync(file, 'utf8'));
    const derived = options.cache ? fileCache(options.cache, `${read(fileURLToPath(import.meta.url))}\0${espree.version}`) : noFileCache();
    const { modules } = declarationModules(root, options);
    const declarationFiles = new Set(modules.map(({ file }) => file));
    const { SETTINGS } = await import(path.join(root, INDEX));
    const { REMOVED_SETTING_PATHS } = await import(path.join(root, 'src/settings-model/settings-compat.js'));

    /** @type {Map<string, Map<string, string>>} each declaration module's exports, each by the setting it declares */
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

    const declared = Object.values(SETTINGS).flatMap(schema => schema.page ?? []);
    const allowed = [...declared, ...REMOVED_SETTING_PATHS];
    const near = (/** @type {string} */ a, /** @type {string} */ b) => a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);
    const problems = [...accessed].filter(at => !allowed.some(path => near(at, path))).map(at => `undeclared\t${at}`);
    for (const [name, schema] of Object.entries(SETTINGS)) {
        const file = modules.find(module => exportsOf.get(module.file)?.has(name))?.file;
        const exportName = file === undefined ? undefined : exportsOf.get(file)?.get(name);
        const isRead = (file !== undefined && (imported.has(`${file}\t${exportName}`) || imported.has(`${file}\t*`)))
            || written.has(name) || (schema.page ?? []).some(page => [...accessed].some(at => near(at, page)));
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
        if (added.length) console.error(`Settings read without a declaration, or declared and read nowhere (${BASELINE} allows only what it lists):\n${added.map(line => `  ${line.replace('\t', ': ')}`).join('\n')}`);
        if (gone.length) console.error(`${BASELINE} lists what is fixed; run 'bun scripts/settings-access.mjs --update':\n${gone.map(line => `  ${line.replace('\t', ': ')}`).join('\n')}`);
        if (added.length || gone.length) process.exitCode = 1;
    }
}
