import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, expect, inject, test } from 'vite-plus/test';
import {
    BUNDLE,
    ENTRY,
    buildUi,
    currentBuild,
    ensureUi,
    filesOf,
    packUi,
    serveUi,
    sources,
    uiReleaseKey,
    uiSourceHash,
} from './index.ts';

declare module 'vite-plus/test' {
    interface ProvidedContext {
        /** Test run root (`tests/util/vitest-run-root.js`); every temp dir a test makes goes here. */
        testTmpdir: string;
    }
}

const temp = fs.mkdtempSync(path.join(inject('testTmpdir'), 'st-ui-build-'));
const built = path.join(temp, 'built');
const servers: { close(): void }[] = [];

const releases = express();
const published: { bundle: string | null } = { bundle: null };
releases.get('/:release/:file', (request, response) => {
    if (published.bundle !== null && request.params.file === BUNDLE) {
        response.type('json').send(published.bundle);
        return;
    }
    response.sendStatus(404);
});

const releasesUrl: { value: string } = { value: '' };
beforeAll(async () => {
    await buildUi({ outDir: built });
    const server = releases.listen(0);
    servers.push(server);
    await new Promise((resolve) => server.once('listening', resolve));
    releasesUrl.value = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
    for (const server of servers) server.close();
    fs.rmSync(temp, { recursive: true, force: true });
});

async function start(dev: boolean, outDir = built) {
    const app = express();
    const served = await serveUi({ dev, outDir, releases: releasesUrl.value });
    app.use(served.router);
    app.use((_request, response) => void response.status(404).send('not the page'));
    const server = app.listen(0);
    servers.push(server);
    await new Promise((resolve) => server.once('listening', resolve));
    return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, served };
}

async function builtDir(outDir: string): Promise<string> {
    const dir = await currentBuild({ outDir });
    if (dir === null) throw new Error(`${outDir}: no build`);
    return dir;
}

const readJson = <T>(file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as T;

/** URL -> content of each file a page served this build may request. */
function urlsOf(build: string): Map<string, Buffer> {
    const urls = new Map<string, Buffer>();
    for (const file of fs.readdirSync(build, { recursive: true, encoding: 'utf8' })) {
        const full = path.join(build, file);
        const parts = file.split(path.sep);
        if (!fs.statSync(full).isFile() || parts.some((part) => part.startsWith('.'))) continue;
        if (parts[0] === 'ui') urls.set(`/${parts.join('/')}`, fs.readFileSync(full));
        else if (parts[0] === 'lib' && parts.length === 2) urls.set(`/${parts[1]}`, fs.readFileSync(full));
    }
    return urls;
}

async function withRelease<T>(bundle: string, work: () => Promise<T>): Promise<T> {
    published.bundle = bundle;
    try {
        return await work();
    } finally {
        published.bundle = null;
    }
}

/** A release of `outDir`'s build with a changed entry module, standing in for a build of changed source. */
async function changedRelease(outDir: string): Promise<{ bundle: string; entry: string; text: string }> {
    const { files } = JSON.parse(await packUi({ outDir })) as { files: Record<string, string> };
    const manifest = JSON.parse(Buffer.from(files['ui/.vite/manifest.json']!, 'base64').toString()) as Record<
        string,
        { file: string }
    >;
    const main = manifest['src/main.tsx']!;
    const text = `${Buffer.from(files[`ui/${main.file}`]!, 'base64').toString()}\n// changed\n`;
    delete files[`ui/${main.file}`];
    main.file = 'assets/main-changed.js';
    files[`ui/${main.file}`] = Buffer.from(text).toString('base64');
    files['ui/.vite/manifest.json'] = Buffer.from(JSON.stringify(manifest)).toString('base64');
    return { bundle: JSON.stringify({ files }), entry: `/ui/${main.file}`, text };
}

test('serves a matching build with an immutable entry only', async () => {
    const { origin, served } = await start(false);
    const manifest = readJson<Record<string, { file: string }>>(
        path.join(await builtDir(built), 'ui/.vite/manifest.json'),
    );
    const { imports } = await served.current();
    const entry = imports[ENTRY];
    expect(entry).toBe(`/ui/${manifest['src/main.tsx']?.file}`);
    const response = await fetch(`${origin}${entry}`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toMatch(/immutable/);
    expect(await response.text()).toMatch(/export\s*\{[^}]*\bstart\b/);
    expect(await (await fetch(`${origin}/ui/entry.js`)).text()).toBe(`export * from '${entry}';\n`);
    expect((await fetch(`${origin}/elsewhere.js`)).status).toBe(404);
    const hashed = await fetch(`${origin}${imports['/lib.js']}`);
    expect(hashed.headers.get('cache-control')).toMatch(/immutable/);
    const lib = await hashed.text();
    expect(lib).not.toMatch(/from ['"]fuse\.js['"]/);
    expect(lib).toMatch(/export\s*\{[^}]*\bFuse\b/);
    expect(await (await fetch(`${origin}/lib.js`)).text()).toBe(lib);
});

test('answers a file of the page that no build has with a 404 and no page', async () => {
    const { origin } = await start(false);
    for (const missing of ['/ui/assets/main-missing.js', '/ui/', '/ui/.vite/manifest.json']) {
        const response = await fetch(`${origin}${missing}`);
        expect(response.status).toBe(404);
        expect(response.headers.get('content-type')).not.toMatch(/html/);
        expect(await response.text()).not.toBe('not the page');
    }
});

test('replaces a build of other source with its release', async () => {
    const stale = path.join(temp, 'stale');
    fs.cpSync(built, stale, { recursive: true });
    fs.writeFileSync(path.join(await builtDir(stale), '.source-hash'), 'other source');
    await withRelease(await packUi({ outDir: built }), async () => {
        expect(await ensureUi({ outDir: stale, releases: releasesUrl.value })).toBe('downloaded');
    });
    expect(fs.readFileSync(path.join(await builtDir(stale), '.source-hash'), 'utf8')).toBe(await uiSourceHash());
});

test('a page served before a new build loads all its files, and one served after loads the new ones', async () => {
    const live = path.join(temp, 'live');
    await withRelease(await packUi({ outDir: built }), () => ensureUi({ outDir: live, releases: releasesUrl.value }));
    const { origin, served } = await start(false, live);
    const before = await served.current();
    const oldBuild = await builtDir(live);
    const oldFiles = urlsOf(oldBuild);
    const changed = await changedRelease(live);

    fs.writeFileSync(path.join(oldBuild, '.source-hash'), 'the source before its change');
    await withRelease(changed.bundle, async () => {
        expect(await ensureUi({ outDir: live, releases: releasesUrl.value })).toBe('downloaded');
    });
    expect(await builtDir(live)).not.toBe(oldBuild);

    expect(oldFiles.has(before.imports[ENTRY]!)).toBe(true);
    for (const [url, content] of oldFiles) {
        const response = await fetch(`${origin}${url}`);
        expect([url, response.status]).toEqual([url, 200]);
        if (url.endsWith('.js')) expect(response.headers.get('content-type')).toMatch(/javascript/);
        expect(Buffer.from(await response.arrayBuffer()).equals(content)).toBe(true);
    }

    const after = await served.current();
    expect(after.id).not.toBe(before.id);
    expect(after.imports[ENTRY]).toBe(changed.entry);
    expect(await (await fetch(`${origin}${changed.entry}`)).text()).toBe(changed.text);
    expect(await (await fetch(`${origin}/ui/entry.js`)).text()).toBe(`export * from '${changed.entry}';\n`);

    // Still served by this server, so kept by the next build.
    expect(await ensureUi({ outDir: live, releases: releasesUrl.value })).toBe('current');
    expect(fs.existsSync(oldBuild)).toBe(true);
});

test('removes a build once no running server has served it', async () => {
    const outDir = path.join(temp, 'removed');
    await withRelease(await packUi({ outDir: built }), () => ensureUi({ outDir, releases: releasesUrl.value }));
    const first = await builtDir(outDir);
    await start(false, outDir);
    const { bundle } = await changedRelease(outDir);
    fs.writeFileSync(path.join(first, '.source-hash'), 'the source before its change');
    await withRelease(bundle, () => ensureUi({ outDir, releases: releasesUrl.value }));
    const second = await builtDir(outDir);
    fs.cpSync(second, path.join(outDir, 'builds', 'of-an-exited-server'), { recursive: true });
    fs.writeFileSync(path.join(outDir, 'servers', '999999999.1-0'), JSON.stringify(['of-an-exited-server']));

    expect(await ensureUi({ outDir, releases: releasesUrl.value })).toBe('current');
    expect(fs.readdirSync(path.join(outDir, 'builds')).sort()).toEqual(
        [path.basename(first), path.basename(second)].sort(),
    );
    expect(fs.readdirSync(path.join(outDir, 'servers')).some((name) => name.startsWith('999999999.'))).toBe(false);
});

test('builds once for concurrent calls when no release matches the source, and the build is complete', async () => {
    const empty = path.join(temp, 'empty');
    const results = await Promise.all([
        ensureUi({ outDir: empty, releases: releasesUrl.value }),
        ensureUi({ outDir: empty, releases: releasesUrl.value }),
    ]);
    expect(results.sort()).toEqual(['built', 'current']);
    expect(fs.readdirSync(path.join(empty, 'builds'))).toHaveLength(1);
    const build = await builtDir(empty);
    expect(fs.readFileSync(path.join(build, '.source-hash'), 'utf8')).toBe(await uiSourceHash());
    for (const manifest of ['ui/.vite/manifest.json', 'lib/.vite/manifest.json'])
        for (const { file } of Object.values(readJson<Record<string, { file: string }>>(path.join(build, manifest))))
            expect(fs.existsSync(path.join(build, path.dirname(path.dirname(manifest)), file))).toBe(true);
    expect(fs.existsSync(path.join(empty, 'staging'))).toBe(false);
    expect(await ensureUi({ outDir: empty, releases: releasesUrl.value })).toBe('current');
});

test('rejects a release that writes outside the build', async () => {
    const target = path.join(temp, 'refused');
    published.bundle = JSON.stringify({ files: { '../escaped.txt': Buffer.from('x').toString('base64') } });
    try {
        await expect(ensureUi({ outDir: target, releases: releasesUrl.value })).rejects.toThrow(/outside the build/);
        expect(fs.existsSync(path.join(temp, 'escaped.txt'))).toBe(false);
    } finally {
        published.bundle = null;
    }
});

test('compiles a module on request in dev mode, including JSX', async () => {
    const { origin } = await start(true);
    const response = await fetch(`${origin}/ui/test/jsx-fixture.tsx`);
    expect(response.status).toBe(200);
    const code = await response.text();
    expect(code).toMatch(/template\(/);
    expect(code).not.toContain('<b>{');
    expect(await (await fetch(`${origin}/ui/entry.js`)).text()).toBe(`export * from '/ui/src/main.tsx';\n`);
});

test('builds the libraries beside the page with shared code once', async () => {
    const dir = path.join(await builtDir(built), 'lib');
    const entries = Object.values(
        readJson<Record<string, { file: string; name?: string; isEntry?: boolean }>>(
            path.join(dir, '.vite/manifest.json'),
        ),
    ).filter((chunk) => chunk.isEntry === true);
    const fileOf = (name: string) => entries.find((chunk) => chunk.name === name)?.file ?? '';
    expect(fs.readFileSync(path.join(dir, fileOf('lib')), 'utf8')).toMatch(/export\s*\{[^}]*\bFuse\b/);
    expect(fs.readFileSync(path.join(dir, fileOf('live-editor-lib')), 'utf8')).toMatch(/export\s*\{[^}]*\bstate\b/);
    const files = fs.readdirSync(dir).filter((file) => file.endsWith('.js'));
    const holding = files.filter((file) =>
        fs.readFileSync(path.join(dir, file), 'utf8').includes('Unrecognized extension value'),
    );
    expect(holding).toHaveLength(1);
});

test("names a source's release by its hash", async () => {
    expect(uiReleaseKey(await uiSourceHash())).toMatch(/^[0-9a-f]{16}$/);
});

test('hashes every build input and no installed, built or test file', async () => {
    const files = (await Promise.all((await sources()).map(filesOf)))
        .flat()
        .map((file) => path.relative(path.resolve(import.meta.dirname, '..'), file));
    expect(files).toEqual(
        expect.arrayContaining([
            'tsconfig.base.json',
            'ui/tsconfig.json',
            'page/tsconfig.json',
            'kit/src/style.css',
            'protocol/package.json',
            'serve-ui/index.ts',
        ]),
    );
    expect(files.filter((file) => /(^|\/)(node_modules|dist|test)\//.test(file) || /\.test\.tsx?$/.test(file))).toEqual(
        [],
    );
});
