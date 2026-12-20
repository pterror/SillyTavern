import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { Request, Response, Router } from 'express';

const UI_ROOT = path.resolve(import.meta.dirname, '../ui');
const CONFIG_FILE = path.join(UI_ROOT, 'vite.config.ts');
const PUBLIC = path.resolve(UI_ROOT, '../../public');
const DIST = path.join(UI_ROOT, 'dist');
// Built in one build, so the editor and the reader share one copy of CodeMirror and lezer.
const LIBRARIES = { lib: path.join(PUBLIC, 'lib.js'), 'live-editor-lib': path.join(PUBLIC, 'live-editor-lib.js') };
const PAGE_DIR = 'ui';
const LIBRARY_DIR = 'lib';
const SOURCE_HASH_FILE = '.source-hash';
const MANIFEST = '.vite/manifest.json';

// An outDir holds its builds in BUILDS, each under its own name, and names the current one in CURRENT. A build is made
// in STAGING and moved into BUILDS whole, and CURRENT is replaced by a rename, so a reader only sees complete builds.
// Whatever changes BUILDS, CURRENT or STAGING holds LOCK. Each running server lists in SERVERS the builds it has served,
// and those are kept while it runs.
const CURRENT = 'current';
const BUILDS = 'builds';
const STAGING = 'staging';
const LOCK = 'lock';
const SERVERS = 'servers';
const LOCK_POLL_MS = 100;

const FEATURES = path.resolve(UI_ROOT, '../features');

export async function sources(): Promise<string[]> {
    const features = (await fs.readdir(FEATURES)).sort().map((name) => path.join(FEATURES, name));
    return [
        ...Object.values(LIBRARIES),
        UI_ROOT,
        path.resolve(UI_ROOT, '../page'),
        path.resolve(UI_ROOT, '../kit'),
        path.resolve(UI_ROOT, '../protocol'),
        path.resolve(UI_ROOT, '../tsconfig.base.json'),
        ...features,
        path.resolve(UI_ROOT, '../../vendor/interact'),
        path.resolve(UI_ROOT, '../../bun.lock'),
        // This file: it defines how a build is made and laid out.
        import.meta.filename,
    ];
}

const notSource = (name: string) =>
    name === 'node_modules' || name === 'dist' || name === 'test' || /\.test\.tsx?$/.test(name);

export const ENTRY = '/ui/entry.js';

export const RELEASE_BASE = 'https://github.com/pterror/SillyTavern/releases/download';
export const BUNDLE = 'ui.json';
type Bundle = { files: Record<string, string> };

export async function filesOf(entry: string): Promise<string[]> {
    const stat = await fs.stat(entry);
    if (!stat.isDirectory()) return [entry];
    const names = (await fs.readdir(entry)).filter((name) => !notSource(name)).sort();
    return (await Promise.all(names.map((name) => filesOf(path.join(entry, name))))).flat();
}

export async function uiSourceHash(): Promise<string> {
    const hash = crypto.createHash('sha256');
    for (const file of (await Promise.all((await sources()).map(filesOf))).flat()) {
        hash.update(path.relative(UI_ROOT, file))
            .update('\0')
            .update(await fs.readFile(file))
            .update('\0');
    }
    return hash.digest('hex');
}

export const uiReleaseKey = (source: string) => source.slice(0, 16);

const token = () => crypto.randomBytes(8).toString('hex');

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

/** The process's start time in clock ticks since boot, or null when it isn't running or the system has no `/proc`. */
function startTime(pid: number): string | null {
    try {
        const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
        return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null;
    } catch {
        return null;
    }
}

/** `<pid>.<start time>`; the start time keeps a later process that reuses the pid from passing as this one. */
const SELF = `${process.pid}.${startTime(process.pid) ?? ''}`;

function isAlive(owner: string): boolean {
    const [pid, start] = owner.split('.');
    if (process.platform === 'linux') return start !== '' && startTime(Number(pid)) === start;
    try {
        process.kill(Number(pid), 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
}

/** Writes `file` with one rename from a temp file `.<SELF>-<token>`. */
async function writeAtomically(file: string, content: string) {
    const temp = path.join(path.dirname(file), `.${SELF}-${token()}`);
    await fs.writeFile(temp, content);
    await fs.rename(temp, file);
}

/** Owner of a `writeAtomically` temp file, or null if `name` isn't one. */
const tempOwner = (name: string) => /^\.(\d+\.\d*)-[0-9a-f]+$/.exec(name)?.[1] ?? null;

/**
 * Runs `work` holding `outDir`'s lock, exclusive across processes and calls.
 *
 * The lock is a sequence of directories `<n>`, each with an `owner` file and, once released, a `released` file. The
 * highest `<n>` is held while unreleased and its owner is alive. To take it, rename a fresh directory to `<n + 1>`: a
 * rename onto a non-empty directory fails, so each number has one taker, and a dead owner never blocks.
 */
async function withLock<T>(outDir: string, work: () => Promise<T>): Promise<T> {
    const dir = path.join(outDir, LOCK);
    await fs.mkdir(dir, { recursive: true });
    const held = await takeLock(dir);
    try {
        return await work();
    } finally {
        await fs.writeFile(path.join(dir, String(held), 'released'), '');
    }
}

async function takeLock(dir: string): Promise<number> {
    for (;;) {
        const names = await fs.readdir(dir);
        const numbers = names.filter((name) => /^\d+$/.test(name)).map(Number);
        const top = Math.max(0, ...numbers);
        if (top > 0 && !(await isFree(path.join(dir, String(top))))) {
            await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
            continue;
        }
        const mine = path.join(dir, `.${SELF}-${token()}`);
        await fs.mkdir(mine);
        await fs.writeFile(path.join(mine, 'owner'), SELF);
        const taken = top + 1;
        try {
            await fs.rename(mine, path.join(dir, String(taken)));
        } catch {
            await fs.rm(mine, { recursive: true, force: true });
            continue;
        }
        // A rename onto a directory emptied mid-removal succeeds; if a higher number exists, someone else holds the lock.
        if (Math.max(0, ...(await fs.readdir(dir)).filter((name) => /^\d+$/.test(name)).map(Number)) !== taken) {
            await fs.rm(path.join(dir, String(taken)), { recursive: true, force: true });
            continue;
        }
        for (const name of names) {
            const owner = tempOwner(name);
            if ((/^\d+$/.test(name) && Number(name) < taken) || (owner !== null && !isAlive(owner)))
                await fs.rm(path.join(dir, name), { recursive: true, force: true }).catch(() => {});
        }
        return taken;
    }
}

async function isFree(lock: string): Promise<boolean> {
    try {
        await fs.access(path.join(lock, 'released'));
        return true;
    } catch {
        // not released
    }
    try {
        return !isAlive(await fs.readFile(path.join(lock, 'owner'), 'utf8'));
    } catch (error) {
        // Removed by a later holder; the next poll sees that one.
        if (isMissing(error)) return false;
        throw error;
    }
}

const readCurrent = (outDir: string) =>
    fs.readFile(path.join(outDir, CURRENT), 'utf8').then(
        (name) => name.trim(),
        (error: unknown) => {
            if (isMissing(error)) return null;
            throw error;
        },
    );

const sourceOf = (build: string) =>
    fs.readFile(path.join(build, SOURCE_HASH_FILE), 'utf8').catch((error: unknown) => {
        if (isMissing(error)) return null;
        throw error;
    });

/** Directory of `outDir`'s current build, or null before the first build. */
export async function currentBuild({ outDir = DIST }: { outDir?: string } = {}): Promise<string | null> {
    const name = await readCurrent(outDir);
    return name === null ? null : path.join(outDir, BUILDS, name);
}

/**
 * Call under the lock. Runs `make` on a new STAGING directory, moves it into BUILDS, makes it CURRENT, then removes
 * unserved builds.
 */
async function replaceCurrent(outDir: string, source: string, make: (dir: string) => Promise<void>) {
    await fs.mkdir(path.join(outDir, STAGING), { recursive: true });
    await fs.mkdir(path.join(outDir, BUILDS), { recursive: true });
    const name = `${uiReleaseKey(source)}-${token()}`;
    const dir = path.join(outDir, STAGING, name);
    try {
        await make(dir);
    } catch (error) {
        await fs.rm(dir, { recursive: true, force: true });
        throw error;
    }
    await fs.rename(dir, path.join(outDir, BUILDS, name));
    await writeAtomically(path.join(outDir, CURRENT), name);
    await removeUnserved(outDir);
}

/** Call under the lock. Removes every build that is neither current nor listed by a live server. */
async function removeUnserved(outDir: string) {
    const kept = new Set<string>();
    const servers = path.join(outDir, SERVERS);
    const staging = path.join(outDir, STAGING);
    for (const dir of [servers, staging, path.join(outDir, BUILDS)]) await fs.mkdir(dir, { recursive: true });
    for (const name of await fs.readdir(servers)) {
        const owner = tempOwner(name) ?? name.split('-')[0] ?? '';
        if (!isAlive(owner)) {
            await fs.rm(path.join(servers, name), { force: true });
            continue;
        }
        if (tempOwner(name) !== null) continue;
        try {
            for (const build of JSON.parse(await fs.readFile(path.join(servers, name), 'utf8')) as string[])
                kept.add(build);
        } catch (error) {
            if (!isMissing(error)) throw error;
        }
    }
    // Read after the server lists: a server lists a build before checking that it is still current.
    const current = await readCurrent(outDir);
    if (current !== null) kept.add(current);
    for (const name of await fs.readdir(path.join(outDir, BUILDS))) {
        if (!kept.has(name)) await fs.rename(path.join(outDir, BUILDS, name), path.join(staging, name));
    }
    // Under the lock, STAGING holds only removed builds and leftovers of dead holders.
    await fs.rm(staging, { recursive: true, force: true });
    for (const name of await fs.readdir(outDir)) {
        const owner = tempOwner(name);
        if (owner !== null && !isAlive(owner)) await fs.rm(path.join(outDir, name), { force: true });
    }
}

async function viteBuild(dir: string, source: string) {
    const { build } = await import('vite');
    await build({
        configFile: CONFIG_FILE,
        root: UI_ROOT,
        logLevel: 'warn',
        build: { outDir: path.join(dir, PAGE_DIR) },
    });
    await build({
        configFile: false,
        root: PUBLIC,
        logLevel: 'warn',
        build: {
            outDir: path.join(dir, LIBRARY_DIR),
            emptyOutDir: false,
            minify: true,
            manifest: true,
            // Content-hashed names, so a page served an older build still gets that build's libraries.
            lib: { entry: LIBRARIES, formats: ['es'], fileName: (_format, name) => `${name}-[hash].js` },
        },
    });
    await fs.writeFile(path.join(dir, SOURCE_HASH_FILE), source);
}

/**
 * Builds `ui` and makes the build current, unless a build of the same source became current while waiting for the
 * lock.
 */
export async function buildUi({ outDir = DIST }: { outDir?: string } = {}): Promise<void> {
    await fs.mkdir(outDir, { recursive: true });
    const before = await readCurrent(outDir);
    await withLock(outDir, async () => {
        const source = await uiSourceHash();
        const current = await readCurrent(outDir);
        if (current !== before && current !== null && (await sourceOf(path.join(outDir, BUILDS, current))) === source)
            return;
        await replaceCurrent(outDir, source, (dir) => viteBuild(dir, source));
    });
}

export async function packUi({ outDir = DIST }: { outDir?: string } = {}): Promise<string> {
    const build = await currentBuild({ outDir });
    if (build === null) throw new Error(`${outDir}: no build`);
    const files: Bundle['files'] = {};
    for (const file of await filesOf(build))
        files[path.relative(build, file).split(path.sep).join('/')] = (await fs.readFile(file)).toString('base64');
    return JSON.stringify({ files } satisfies Bundle);
}

async function unpack(bundle: Bundle, outDir: string) {
    for (const [name, content] of Object.entries(bundle.files)) {
        const target = path.resolve(outDir, name);
        if (path.relative(outDir, target).startsWith('..') || path.isAbsolute(name))
            throw new Error(`${name}: path outside the build`);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, Buffer.from(content, 'base64'));
    }
}

/** Makes a build of the current source current: the existing one, the release's, or a local build. */
export async function ensureUi({
    outDir = DIST,
    releases = RELEASE_BASE,
}: { outDir?: string; releases?: string } = {}): Promise<'current' | 'downloaded' | 'built'> {
    await fs.mkdir(outDir, { recursive: true });
    return withLock(outDir, async () => {
        const source = await uiSourceHash();
        const current = await currentBuild({ outDir });
        if (current !== null && (await sourceOf(current)) === source) {
            await removeUnserved(outDir);
            return 'current';
        }
        const url = `${releases}/ui-${uiReleaseKey(source)}/${BUNDLE}`;
        const response = await fetch(url).catch(() => null);
        if (response?.ok === true) {
            const bundle = (await response.json()) as Bundle;
            await replaceCurrent(outDir, source, async (dir) => {
                await unpack(bundle, dir);
                if ((await sourceOf(dir)) !== source) throw new Error(`${url}: not a build of this source`);
            });
            return 'downloaded';
        }
        try {
            await import('vite');
        } catch {
            throw new Error(
                `No released UI build for this source (${url}: ${response ? `HTTP ${response.status}` : 'unreachable'}); ` +
                    'building it locally needs the dev dependencies (bun install without --production).',
            );
        }
        await replaceCurrent(outDir, source, (dir) => viteBuild(dir, source));
        return 'built';
    });
}

export type ServeUiOptions = {
    dev: boolean;
    outDir?: string;
    releases?: string;
};

export type ServedBuild = {
    /** Unique per build. */
    id: string;
    /** Import map entries pointing a page at this build's entry and libraries. */
    imports: Record<string, string>;
};

export type ServedUi = {
    router: Router;
    /** Re-read on each call, so a build made while the server runs is served next. */
    current: () => Promise<ServedBuild>;
};

type Build = ServedBuild & {
    directory: string;
    /** Served files, as paths relative to `directory`. */
    files: Set<string>;
    /** Library URL -> its file in this build. */
    libraries: Map<string, string>;
};

/** Files under `dir` as `/`-separated relative paths, skipping any path with a dot-prefixed part. */
async function servedFiles(dir: string): Promise<string[]> {
    return (await fs.readdir(dir, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep))
        .filter((parts) => !parts.some((part) => part.startsWith('.')))
        .map((parts) => parts.join('/'));
}

type Manifest = Record<string, { file: string; name?: string; isEntry?: boolean }>;

async function loadBuild(outDir: string, id: string, dev: boolean): Promise<Build> {
    const directory = path.join(outDir, BUILDS, id);
    const manifest = async (dir: string) =>
        JSON.parse(await fs.readFile(path.join(directory, dir, MANIFEST), 'utf8')) as Manifest;
    const imports: Record<string, string> = {};
    const libraries = new Map<string, string>();
    const built = Object.values(await manifest(LIBRARY_DIR));
    for (const [name, file] of Object.entries(LIBRARIES)) {
        const entry = built.find((chunk) => chunk.isEntry === true && chunk.name === name);
        if (!entry) throw new Error(`build ${id}: no library ${name}`);
        const url = `/${path.relative(PUBLIC, file).split(path.sep).join('/')}`;
        imports[url] = `/${entry.file}`;
        libraries.set(url, entry.file);
    }
    if (dev) {
        imports[ENTRY] = '/ui/src/main.tsx';
    } else {
        const main = (await manifest(PAGE_DIR))['src/main.tsx'];
        if (!main) throw new Error(`build ${id}: no entry src/main.tsx`);
        imports[ENTRY] = `/${PAGE_DIR}/${main.file}`;
    }
    return { id, imports, directory, files: new Set(await servedFiles(directory)), libraries };
}

const IMMUTABLE = { immutable: true, maxAge: '365d' } as const;

export async function serveUi({ dev, outDir = DIST, releases = RELEASE_BASE }: ServeUiOptions): Promise<ServedUi> {
    await ensureUi({ outDir, releases });
    // Every build served since startup, latest last: a page served any of them may still request its files.
    const served = new Map<string, Build>();
    const servers = path.join(outDir, SERVERS);
    const list = path.join(servers, `${SELF}-${token()}`);
    await fs.mkdir(servers, { recursive: true });
    let listing = Promise.resolve();

    async function current(): Promise<Build> {
        const name = await readCurrent(outDir);
        const known = name === null ? undefined : served.get(name);
        if (known) return known;
        const listed = listing.then(serveNewBuild);
        listing = listed.then(
            () => {},
            () => {},
        );
        return listed;
    }

    async function serveNewBuild(): Promise<Build> {
        for (;;) {
            const name = await readCurrent(outDir);
            if (name === null) throw new Error(`${outDir}: no build`);
            const known = served.get(name);
            if (known) return known;
            // List before checking it is current: `removeUnserved` keeps every build a live server lists.
            await writeAtomically(list, JSON.stringify([...served.keys(), name]));
            if ((await readCurrent(outDir)) !== name) continue;
            const build = await loadBuild(outDir, name, dev);
            served.set(name, build);
            return build;
        }
    }

    /** The served build that has `relative`, trying the current build first. */
    async function find(relative: string): Promise<Build | null> {
        const now = await current();
        if (now.files.has(relative)) return now;
        for (const build of [...served.values()].reverse()) if (build.files.has(relative)) return build;
        return null;
    }

    const route =
        (handle: (request: Request, response: Response) => Promise<boolean>) =>
        (request: Request, response: Response, next: (error?: unknown) => void) => {
            handle(request, response).then((handled) => {
                if (!handled) next();
            }, next);
        };

    const router = express.Router();
    router.get(
        ENTRY,
        route(async (_request, response) => {
            const build = await current();
            response
                .type('text/javascript')
                .set('Cache-Control', 'no-cache')
                .send(`export * from '${build.imports[ENTRY]}';\n`);
            return true;
        }),
    );
    // Libraries and their shared chunks, served at the root beside the old page's modules.
    router.get(
        /^\/[^/]+\.js$/,
        route(async (request, response) => {
            const now = await current();
            const library = now.libraries.get(request.path);
            if (library !== undefined) {
                response.type('text/javascript').sendFile(`${LIBRARY_DIR}/${library}`, {
                    root: now.directory,
                    cacheControl: false,
                    headers: { 'Cache-Control': 'no-cache' },
                });
                return true;
            }
            const relative = `${LIBRARY_DIR}${request.path}`;
            const build = await find(relative);
            if (build === null) return false;
            response.type('text/javascript').sendFile(relative, { root: build.directory, ...IMMUTABLE });
            return true;
        }),
    );
    if (dev) {
        const { createServer } = await import('vite');
        const server = await createServer({
            configFile: CONFIG_FILE,
            root: UI_ROOT,
            server: { middlewareMode: true },
            appType: 'custom',
        });
        router.use(server.middlewares);
    } else {
        router.use(
            `/${PAGE_DIR}`,
            route(async (request, response) => {
                if (request.method !== 'GET' && request.method !== 'HEAD') return false;
                let relative: string;
                try {
                    relative = `${PAGE_DIR}${decodeURIComponent(request.path)}`;
                } catch {
                    return false;
                }
                const build = await find(relative);
                if (build === null) return false;
                response.sendFile(relative, { root: build.directory, ...IMMUTABLE });
                return true;
            }),
        );
    }
    // 404 here so a missing build file doesn't fall through to the server's other routes.
    router.use(`/${PAGE_DIR}`, (_request, response) => void response.sendStatus(404));
    await current();
    return {
        router,
        current: async () => {
            const { id, imports } = await current();
            return { id, imports };
        },
    };
}
