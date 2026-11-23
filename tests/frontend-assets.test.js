import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';

import { ASSET_VERSION_PARAM, FrontendAssets, frontendAssetMiddleware } from '../src/frontend-assets.js';
import { testTmpdir } from './util/temp-run-root.js';

let root;
let publicDirectory;

/**
 * @param {string} file
 * @param {string} content
 */
function write(file, content) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    const time = new Date(Date.now() + Math.floor(Math.random() * 1e6));
    fs.utimesSync(file, time, time);
}

/**
 * @param {Record<string, string>} [moduleAliases]
 */
function makeAssets(moduleAliases = {}) {
    return new FrontendAssets({
        publicDirectory,
        userCssPath: () => path.join(root, 'data', '_css', 'user.css'),
        moduleAliases: async () => moduleAliases,
    });
}

beforeAll(() => {
    root = fs.mkdtempSync(path.join(testTmpdir(), 'st-frontend-assets-'));
    publicDirectory = path.join(root, 'public');
    write(path.join(publicDirectory, 'index.html'), '<html><head><link href="style.css" rel="stylesheet"></head><body><script type="module" src="script.js"></script><a href="#top">x</a><img src="https://example.com/a.png"></body></html>');
    write(path.join(publicDirectory, 'script.js'), 'import "./scripts/a.js";');
    write(path.join(publicDirectory, 'scripts/a.js'), 'export const a = 1;');
    write(path.join(publicDirectory, 'scripts/templates/t.html'), '<div></div>');
    write(path.join(publicDirectory, 'style.css'), '@import url(css/child.css);\nbody { background: url("img/bg.png"); }\n.x { background: url(data:image/png;base64,AAAA); }\n@font-face { src: url(fonts/f.eot?#iefix); }');
    write(path.join(publicDirectory, 'css/child.css'), '@font-face { src: url(../fonts/f.woff2); }');
    write(path.join(publicDirectory, 'fonts/f.woff2'), 'font-1');
    write(path.join(publicDirectory, 'img/bg.png'), 'png-1');
    write(path.join(publicDirectory, 'lib.js'), 'source of lib');
    write(path.join(publicDirectory, '.git/HEAD'), 'ref');
});

afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
});

describe('FrontendAssets', () => {
    test('resolves public files', () => {
        const assets = makeAssets();
        expect(assets.resolve('/lib.js')).toBe(path.join(publicDirectory, 'lib.js'));
        expect(assets.resolve('/scripts/a.js')).toBe(path.join(publicDirectory, 'scripts/a.js'));
        expect(assets.resolve('/../outside.js')).toBeNull();
        expect(assets.resolve('/missing.js')).toBeNull();
    });

    test('changes a file hash only when its content changes', async () => {
        const assets = makeAssets();
        const before = await assets.version('/scripts/a.js');
        expect(await assets.version('/scripts/a.js')).toBe(before);
        write(path.join(publicDirectory, 'scripts/a.js'), 'export const a = 2;');
        const after = await assets.version('/scripts/a.js');
        expect(after).not.toBe(before);
    });

    test('versions css references including nested imports', async () => {
        const assets = makeAssets();
        const font = await assets.version('/fonts/f.woff2');
        const child = await assets.rewritten('/css/child.css', path.join(publicDirectory, 'css/child.css'));
        expect(child.body).toContain(`url(../fonts/f.woff2?${ASSET_VERSION_PARAM}=${font})`);

        const parent = await assets.rewritten('/style.css', path.join(publicDirectory, 'style.css'));
        expect(parent.body).toContain(`@import url(css/child.css?${ASSET_VERSION_PARAM}=${child.hash})`);
        expect(parent.body).toContain('url(data:image/png;base64,AAAA)');
        expect(parent.body).toContain('url(fonts/f.eot?#iefix)');

        write(path.join(publicDirectory, 'fonts/f.woff2'), 'font-2');
        const parentAfter = await assets.rewritten('/style.css', path.join(publicDirectory, 'style.css'));
        expect(parentAfter.hash).not.toBe(parent.hash);
    });

    test('inlines shipped images into shipped css', async () => {
        const assets = makeAssets();
        const css = await assets.rewritten('/style.css', path.join(publicDirectory, 'style.css'));
        expect(css.body).toContain(`url("data:image/png;base64,${Buffer.from(fs.readFileSync(path.join(publicDirectory, 'img/bg.png'))).toString('base64')}")`);
        expect(css.body).not.toContain('img/bg.png');

        write(path.join(publicDirectory, 'img/bg.png'), 'png-2');
        const after = await assets.rewritten('/style.css', path.join(publicDirectory, 'style.css'));
        expect(after.body).toContain(`url("data:image/png;base64,${Buffer.from('png-2').toString('base64')}")`);
        expect(after.hash).not.toBe(css.hash);
    });

    test('versions template src and href links to shipped files', async () => {
        write(path.join(publicDirectory, 'scripts/templates/img.html'), '<img src="/img/bg.png"><img src="{{avatar}}"><a href="/scripts/templates/t.html">t</a><link href="../../style.css">');
        const assets = makeAssets();
        const image = await assets.version('/img/bg.png');
        const style = await assets.version('/style.css');
        const template = await assets.rewritten('/scripts/templates/img.html', path.join(publicDirectory, 'scripts/templates/img.html'));
        expect(template.body).toContain(`src="/img/bg.png?${ASSET_VERSION_PARAM}=${image}"`);
        expect(template.body).toContain('src="{{avatar}}"');
        expect(template.body).toContain('href="/scripts/templates/t.html"');
        expect(template.body).toContain(`href="../../style.css?${ASSET_VERSION_PARAM}=${style}"`);
        expect(await assets.version('/scripts/templates/img.html')).toBe(template.hash);
    });

    test('lists public files in the manifest without .git', async () => {
        const manifest = await makeAssets().manifest();
        expect(manifest.has('/script.js')).toBe(true);
        expect([...manifest.keys()].some(key => key.includes('.git'))).toBe(false);
        expect(manifest.get('/lib.js')).toBe(await makeAssets().version('/lib.js'));
    });

    test('maps a module alias over its public file, and renders another build for other aliases', async () => {
        const index = path.join(publicDirectory, 'index.html');
        const importMap = (/** @type {string} */ body) => JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(body)[1]).imports;
        const before = await makeAssets({ '/lib.js': '/lib-A.js' }).renderIndex(index);
        const after = await makeAssets({ '/lib.js': '/lib-B.js' }).renderIndex(index);
        expect(importMap(before.body)['/lib.js']).toBe('/lib-A.js');
        expect(importMap(after.body)['/lib.js']).toBe('/lib-B.js');
        expect(after.buildId).not.toBe(before.buildId);
    });

    test('adds an import map of every module to the index', async () => {
        const assets = makeAssets();
        const { body, buildId } = await assets.renderIndex(path.join(publicDirectory, 'index.html'));
        const manifest = await assets.manifest();
        const importMap = JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(body)[1]);
        expect(importMap.imports['/scripts/a.js']).toBe(`/scripts/a.js?${ASSET_VERSION_PARAM}=${manifest.get('/scripts/a.js')}`);
        expect(body).toContain(`src="script.js?${ASSET_VERSION_PARAM}=${manifest.get('/script.js')}"`);
        expect(body).toContain(`href="style.css?${ASSET_VERSION_PARAM}=${manifest.get('/style.css')}"`);
        expect(body).toContain('href="#top"');
        expect(body).toContain('src="https://example.com/a.png"');
        const runtime = JSON.parse(/<script type="application\/json" id="st-asset-versions">(.*?)<\/script>/.exec(body)[1]);
        expect(runtime['/scripts/templates/t.html']).toBe(manifest.get('/scripts/templates/t.html'));
        expect(body).toContain(`<meta name="st-build" content="${buildId}">`);
        expect(assets.buildId).toBe(buildId);

        write(path.join(publicDirectory, 'scripts/templates/t.html'), '<div>changed</div>');
        const rebuilt = (await assets.renderIndex(path.join(publicDirectory, 'index.html'))).buildId;
        expect(rebuilt).not.toBe(buildId);
        expect(assets.buildId).toBe(rebuilt);
    });
});

describe('frontendAssetMiddleware', () => {
    /** @type {import('node:http').Server} */
    let server;
    let baseUrl;
    let assets;

    beforeAll(async () => {
        assets = makeAssets();
        const app = express();
        app.use(frontendAssetMiddleware(assets));
        app.use(express.static(publicDirectory));
        await new Promise(resolve => {
            server = app.listen(0, '127.0.0.1', () => resolve(undefined));
        });
        const address = /** @type {import('node:net').AddressInfo} */ (server.address());
        baseUrl = `http://127.0.0.1:${address.port}`;
    });

    afterAll(async () => {
        await new Promise(resolve => server.close(() => resolve(undefined)));
    });

    test('caches the current hash immutably', async () => {
        const hash = await assets.version('/scripts/a.js');
        const response = await fetch(`${baseUrl}/scripts/a.js?${ASSET_VERSION_PARAM}=${hash}`);
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
        expect(await response.text()).toBe(fs.readFileSync(path.join(publicDirectory, 'scripts/a.js'), 'utf8'));
    });

    test('returns 409 with the stale marker for an old hash', async () => {
        const response = await fetch(`${baseUrl}/scripts/a.js?${ASSET_VERSION_PARAM}=oldhash`);
        expect(response.status).toBe(409);
        expect(response.headers.get('x-st-stale-asset')).toBe('1');
    });

    test('revalidates an unversioned request', async () => {
        const response = await fetch(`${baseUrl}/scripts/a.js`);
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('public, max-age=0');
    });

    test('serves rewritten css with an etag of the rewritten text', async () => {
        const css = await assets.rewritten('/style.css', path.join(publicDirectory, 'style.css'));
        const response = await fetch(`${baseUrl}/style.css`);
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('text/css');
        expect(response.headers.get('etag')).toBe(`"${css.hash}"`);
        expect(await response.text()).toBe(css.body);

        const againStatus = await new Promise((resolve, reject) => {
            http.get(`${baseUrl}/style.css`, { headers: { 'If-None-Match': `"${css.hash}"` } }, response => {
                response.resume();
                resolve(response.statusCode);
            }).on('error', reject);
        });
        expect(againStatus).toBe(304);

        const versioned = await fetch(`${baseUrl}/style.css?${ASSET_VERSION_PARAM}=${css.hash}`);
        expect(versioned.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    });

    test('passes through paths that are not frontend files', async () => {
        const response = await fetch(`${baseUrl}/nothing-here.js?${ASSET_VERSION_PARAM}=abc`);
        expect(response.status).toBe(404);
    });
});
