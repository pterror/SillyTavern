import fs from 'node:fs';
import path from 'node:path';

import { DIST_DIR, sourceKey } from './source-hash.js';
import { openBinding } from './binding.js';
import { currentPlatform, libraryFileName } from './platform.js';
import { withSnapshotReads } from './reads.js';
import { withConflicts } from './changes.js';

export class EngineLoadError extends Error {}

/** @type {{ file: string, binding: any }|null} */
let loaded = null;

/**
 * @param {string} file
 */
function load(file) {
    if (loaded?.file !== file) loaded = { file, binding: withConflicts(withSnapshotReads(openBinding(file))) };
    return loaded;
}

/**
 * @param {object} [options]
 * @param {string|null} [options.platform]
 * @param {string} [options.distDir]
 * @returns {{ file: string, binding: any }}
 */
export function loadEngine({ platform = currentPlatform(), distDir = DIST_DIR } = {}) {
    const override = process.env.ST_ENGINE_PATH;
    if (override) {
        if (!fs.existsSync(override)) throw new EngineLoadError(`ST_ENGINE_PATH: no such file: ${override}`);
        return load(override);
    }
    if (!platform) throw new EngineLoadError(`The engine isn't built for ${process.platform}-${process.arch}.`);
    const key = sourceKey();
    const file = path.join(distDir, libraryFileName(key, platform));
    if (!fs.existsSync(file)) throw new EngineLoadError(`No engine build for source hash ${key} in ${distDir}: ${path.basename(file)}.`);
    return load(file);
}

/**
 * @returns {any}
 */
export function getEngine() {
    if (!loaded) throw new EngineLoadError('The engine is not loaded.');
    return loaded.binding;
}
