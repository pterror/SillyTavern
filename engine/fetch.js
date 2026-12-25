import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { DIST_DIR, sourceKey } from './source-hash.js';
import { currentPlatform, libraryFileName } from './platform.js';
import { buildEngine } from './build.js';
import { fetchOutgoing } from '../src/outgoing-fetch.js';

export const RELEASE_BASE = 'https://github.com/pterror/SillyTavern/releases/download';

export class EngineFetchError extends Error {}

/**
 * @param {string} url
 * @returns {Promise<Buffer|null>}
 */
async function download(url) {
    const response = await fetchOutgoing(url);
    if (response.status === 404) return null;
    if (!response.ok) throw new EngineFetchError(`${url}: HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
}

/**
 * @param {string} distDir
 * @param {string} name
 * @param {Buffer} data
 */
function writeDist(distDir, name, data) {
    fs.mkdirSync(distDir, { recursive: true });
    const tmp = path.join(distDir, `${name}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, path.join(distDir, name));
}

/** So many builds besides the one in use stay, so that going back to an earlier version needs no network or cargo. */
const KEPT_BUILDS = 5;

/**
 * Marks `file` as used now, and removes the builds used longest ago.
 * @param {string} distDir
 * @param {string} file
 */
function keepLatest(distDir, file) {
    try {
        fs.utimesSync(file, new Date(), new Date());
    } catch (error) {
        // The app's folder may be read-only.
        if (!['EROFS', 'EACCES', 'EPERM'].includes(error.code)) throw error;
        return;
    }
    fs.readdirSync(distDir)
        .filter(name => /^st-engine-[0-9a-f]{16}-/.test(name) && name !== path.basename(file))
        .map(name => ({ name, used: fs.statSync(path.join(distDir, name)).mtimeMs }))
        .sort((a, b) => b.used - a.used)
        .slice(KEPT_BUILDS)
        .forEach(({ name }) => fs.rmSync(path.join(distDir, name)));
}

/**
 * @param {object} [options]
 * @param {string|null} [options.platform]
 * @param {string} [options.releaseBase]
 * @param {string} [options.distDir]
 * @returns {Promise<string>}
 */
export async function ensureEngine({ platform = currentPlatform(), releaseBase = RELEASE_BASE, distDir = DIST_DIR } = {}) {
    if (!platform) throw new EngineFetchError(`The engine isn't built for ${process.platform}-${process.arch}.`);
    const key = sourceKey();
    const name = libraryFileName(key, platform);
    const existing = path.join(distDir, name);
    if (fs.existsSync(existing)) {
        keepLatest(distDir, existing);
        return existing;
    }
    const url = `${releaseBase}/engine-${key}/${name}`;
    let data;
    try {
        data = await download(url);
    } catch (error) {
        throw new EngineFetchError(`Could not download the engine for source hash ${key} (${error.message}).`, { cause: error });
    }
    if (data) {
        writeDist(distDir, name, data);
        console.log(`Downloaded the engine for source hash ${key}: ${name}`);
        keepLatest(distDir, existing);
        return existing;
    }
    const noRelease = `The engine for source hash ${key} has no release yet (engine-${key})`;
    console.log(`${noRelease}; building it here with cargo. This can take a few minutes.`);
    let file;
    try {
        file = buildEngine({ platform: platform === currentPlatform() ? null : platform, distDir });
    } catch (error) {
        const why = error?.code === 'ENOENT' ? 'cargo was not found' : error.message;
        throw new EngineFetchError(`${noRelease}, and building it here failed (${why}). Install cargo and run \`bun engine/build.js\`, or retry once CI has finished building it.`, { cause: error });
    }
    console.log(`Built the engine for source hash ${key}: ${path.basename(file)}`);
    keepLatest(distDir, existing);
    return file;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
    try {
        await ensureEngine();
    } catch (error) {
        if (!(error instanceof EngineFetchError)) throw error;
        console.error(error.message);
        process.exit(1);
    }
}
