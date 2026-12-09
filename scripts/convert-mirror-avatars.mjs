// Offline companion to chub-mirrorer's --backfill-reencode. Run this on the
// watched card directory first, then use the mirror's backfill for other media.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Database } from 'bun:sqlite';
import { loadEngine } from '../engine/load.js';
import { HASH, TYPE } from '../src/library-engine.js';
import { avatarFile, avatarImage, imageDestination } from '../src/character-avatars.js';
import { read as readCard, nativeCardMime } from '../src/character-card-parser.js';
import { NO_CARD_DATA } from '../src/character-import-error.js';
import { processesHolding } from '../src/store-processes.js';

const { values } = parseArgs({ options: {
    mirror: { type: 'string' }, user: { type: 'string' }, encoder: { type: 'string' },
    run: { type: 'boolean' },
} });
if (!values.mirror || !values.user || !values.encoder || !values.run) {
    console.error('Usage (server and mirror writer stopped): bun scripts/convert-mirror-avatars.mjs --mirror /mnt/ssd/chub --user data/default-user --encoder /path/to/chub-mirrorer --run');
    process.exit(2);
}
const root = fs.realpathSync(values.mirror);
const cards = fs.realpathSync(path.join(root, 'spec_v2'));
const user = fs.realpathSync(values.user);
const directories = { characters: fs.realpathSync(path.join(user, 'characters')) };
const storeDir = fs.realpathSync(path.join(user, 'store'));
const dbPath = fs.realpathSync(path.join(root, 'mirror.sqlite'));
const holders = processesHolding([storeDir, dbPath]);
if (holders === null || holders.length) throw new Error(`Cannot run offline migration while stores are in use: ${holders}`);
const encoder = fs.realpathSync(values.encoder);
const { reencodeInPlace, assertFfmpegAvailable, planMedia, encodeMedia, encodeConcurrency } = await import(pathToFileURL(path.join(encoder, 'src/media.ts')).href);
const { pngChunks, parseWebp } = await import(pathToFileURL(path.join(encoder, 'src/mediaFormats.ts')).href);
await assertFfmpegAvailable();

const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
// A legacy import rewrote chara/ccv3 text. Every other byte (including all
// animation frames, color profiles and trailing data) must match.
function withoutCardText(bytes) {
    if (!bytes.subarray(0, 8).equals(pngSignature)) return bytes;
    const parts = [];
    let from = 0;
    for (const chunk of pngChunks(bytes)) {
        if (chunk.type !== 'tEXt') continue;
        const start = chunk.start + 8;
        const prefix = bytes.toString('latin1', start, Math.min(start + 6, chunk.end - 4)).toLowerCase();
        if (!prefix.startsWith('ccv3\0') && prefix !== 'chara\0') continue;
        parts.push(bytes.subarray(from, chunk.start));
        from = chunk.end;
    }
    return from ? Buffer.concat([...parts, bytes.subarray(from)]) : bytes;
}

function comparableWebp(bytes) {
    const hash = crypto.createHash('sha256');
    for (const { fourcc, data } of parseWebp(bytes)) {
        const payload = fourcc === 'PNGC' ? withoutCardText(Buffer.concat([pngSignature, data])).subarray(8) : data;
        if (fourcc === 'PNGC' && !payload.length) continue;
        hash.update(fourcc + ':' + payload.length + ':').update(payload);
    }
    return hash.digest('hex');
}
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const mirror = new Database(dbPath, { readwrite: true });
const store = await loadEngine().binding.Store.open(storeDir);
const journal = new Database(path.join(user, 'mirror-avatar-migration.sqlite'), { create: true });
journal.exec('CREATE TABLE IF NOT EXISTS pending (id INTEGER PRIMARY KEY CHECK(id=1), job TEXT NOT NULL)');
journal.exec('CREATE TABLE IF NOT EXISTS pending_files (name TEXT PRIMARY KEY, job TEXT NOT NULL)');
const save = journal.prepare('INSERT OR REPLACE INTO pending_files VALUES (?, ?)');
journal.transaction(() => {
    const legacy = journal.query('SELECT job FROM pending').get();
    if (legacy) {
        save.run(JSON.parse(legacy.job).name, legacy.job);
        journal.exec('DELETE FROM pending');
    }
})();
const forget = journal.prepare('DELETE FROM pending_files WHERE name = ?');
let stop = false;
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { stop = true; });
let converted = 0;
let cloned = 0;

async function prepare(name) {
    const source = path.join(cards, name);
    const original = fs.readFileSync(source);
    if (nativeCardMime(original) === 'image/jpeg') {
        // This encoder carries PNG ancillary chunks, but not JPEG card metadata.
        try {
            readCard(original);
            throw new Error(`JPEG contains embedded character data the mirror encoder cannot preserve: ${name}`);
        } catch (error) {
            if (error.code !== NO_CARD_DATA) throw error;
        }
    }
    const before = sha(original);
    const [mtime] = await store.chatQuery('localImportMtimes', { paths: [source] });
    const ids = await store.libraryByHash(HASH.content, Buffer.from(before, 'hex'), Number.MAX_SAFE_INTEGER);
    const owner = mtime?.duplicateOf ?? ids[0];
    if (owner != null && !ids.includes(owner)) ids.push(owner);
    const keys = await store.libraryKeys(ids);
    const matches = [];
    for (const [i, entity] of keys.entries()) {
        if (entity?.type !== TYPE.character) continue;
        const file = avatarFile(directories, entity.key);
        if (!fs.existsSync(file)) continue;
        const previous = fs.readFileSync(file);
        const previousHash = sha(previous);
        if (previousHash === before || withoutCardText(previous).equals(withoutCardText(original))) {
            matches.push({ id: String(ids[i]), key: entity.key, file, previousHash });
        }
    }
    return { cards, storeDir, name, before, owner: owner == null ? null : String(owner), matches };
}

async function migrate(job) {
    if (job.cards !== cards || job.storeDir !== storeDir) throw new Error('Pending migration belongs to different directories');
    const source = path.join(cards, job.name);
    if (!job.existing && fs.existsSync(source)) {
        if (job.to && sha(fs.readFileSync(source)) !== job.before) throw new Error('Original changed while stopped');
        const result = await reencodeInPlace(cards, job.name, (from, to) => {
            const hash = sha(fs.readFileSync(path.join(cards, to)));
            if (job.to && (job.to !== to || job.after !== hash)) throw new Error('Published image changed while stopped');
            job.to = to;
            job.after = hash;
            // Persist the source-to-entity mapping before the encoder unlinks its input.
            save.run(job.name, JSON.stringify(job));
            mirror.query('UPDATE mirror_state SET filename = ? WHERE filename = ?').run(to, from);
        });
        if (result.kind === 'kept') return;
        if (result.kind !== 'converted') throw new Error(`${job.name}: ${result.error ?? result.kind}`);
    }
    const target = path.join(cards, job.to);
    const bytes = fs.readFileSync(target);
    if (sha(bytes) !== job.after) throw new Error('Published mirror image differs from the journal');
    const image = avatarImage(bytes);
    const records = [];
    for (const { id, key, file, previousHash } of job.matches) {
        const dest = imageDestination(directories, key, 'webp');
        if (dest === file) throw new Error(`Unexpected same-path format change: ${file}`);
        if (fs.existsSync(file) && sha(fs.readFileSync(file)) !== (previousHash ?? job.before)) throw new Error(`Avatar changed: ${file}`);
        if (fs.existsSync(dest) && sha(fs.readFileSync(dest)) !== job.after) {
            throw new Error(`Avatar destination occupied: ${dest}`);
        }
        {
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            const tmp = fs.mkdtempSync(path.join(path.dirname(dest), '.reflink-'));
            const stage = path.join(tmp, 'image');
            try {
                execFileSync('cp', ['--reflink=always', '--', target, stage]);
                const fd = fs.openSync(stage, 'r');
                try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
                fs.renameSync(stage, dest);
            } finally {
                fs.rmSync(tmp, { recursive: true, force: true });
            }
        }
        const entity = BigInt(id);
        records.push({ kind: 'cardHash', entity, which: HASH.content, hash: Buffer.from(job.after, 'hex') },
            { kind: 'cardHash', entity, which: HASH.avatarIdentity, hash: Buffer.from(image.avatarIdentityHash, 'hex') },
            { kind: 'cardHash', entity, which: HASH.animated, ...(image.animatedHash ? { hash: Buffer.from(image.animatedHash, 'hex') } : {}) });
    }
    if (job.owner !== null) {
        records.push({ kind: 'localImportMtime', path: target, mtime: fs.statSync(target).mtimeMs, duplicateOf: BigInt(job.owner) });
    }
    if (!job.existing) records.push({ kind: 'localImportMtime', path: source });
    await store.commit(records);
    for (const { file } of job.matches) fs.rmSync(file, { force: true });
    forget.run(job.name);
    cloned += job.matches.length;
    converted++;
}

async function reconcileWebp(name) {
    const target = path.join(cards, name);
    const [tracked] = await store.chatQuery('localImportMtimes', { paths: [target] });
    if (tracked?.duplicateOf == null) return;
    const id = tracked.duplicateOf;
    const [entity] = await store.libraryKeys([id]);
    if (entity?.type !== TYPE.character) return;
    const file = avatarFile(directories, entity.key);
    if (!fs.existsSync(file) || !file.toLowerCase().endsWith('.png')) return;
    const plan = planMedia(file);
    if (plan.action !== 'convert' || plan.type !== 'png') return;
    const tmp = fs.mkdtempSync(path.join(user, '.verify-webp-'));
    try {
        const encoded = path.join(tmp, 'check.webp');
        await encodeMedia(plan, file, encoded);
        const bytes = fs.readFileSync(target);
        if (comparableWebp(fs.readFileSync(encoded)) !== comparableWebp(bytes)) return;
        const job = { cards, storeDir, name, to: name, existing: true, after: sha(bytes),
            owner: String(id), matches: [{ id: String(id), key: entity.key, file, previousHash: sha(fs.readFileSync(file)) }] };
        save.run(job.name, JSON.stringify(job));
        await migrate(job);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

// Reserve every involved character in one synchronous step to avoid deadlocks.
// If another source just converted its avatar, re-read the matches after it finishes.
const activeEntities = new Map();
async function processFile(name) {
    let job = await prepare(name);
    const ids = new Set([...job.matches.map(match => match.id), job.owner].filter(Boolean));
    const previous = [...ids].map(id => activeEntities.get(id)).filter(Boolean);
    const work = (async () => {
        if (previous.length) {
            await Promise.all(previous);
            const fresh = await prepare(name);
            fresh.owner ??= job.owner;
            job = fresh;
        }
        await migrate(job);
    })();
    for (const id of ids) activeEntities.set(id, work);
    try {
        await work;
    } finally {
        for (const id of ids) if (activeEntities.get(id) === work) activeEntities.delete(id);
    }
}

async function processFiles(entries) {
    const input = entries.filter(entry => entry.isFile() && /\.(png|jpe?g)$/i.test(entry.name)).values();
    let failure;
    let completed = 0;
    async function worker() {
        while (!stop && !failure) {
            const { value, done } = input.next();
            if (done) return;
            try {
                await processFile(value.name);
                if (++completed % 1000 === 0) console.log({ completed, converted, cloned });
            } catch (error) {
                failure ??= error;
            }
        }
    }
    console.log('Starting card pass', { workers: encodeConcurrency });
    await Promise.all(Array.from({ length: encodeConcurrency }, worker));
    if (failure) throw failure;
}

try {
    mirror.exec('CREATE INDEX IF NOT EXISTS mirror_state_filename ON mirror_state(filename)');
    for (const row of journal.query('SELECT job FROM pending_files').all()) await migrate(JSON.parse(row.job));
    const entries = fs.readdirSync(cards, { withFileTypes: true });
    for (const entry of entries) {
        if (stop) break;
        if (entry.isFile() && entry.name.toLowerCase().endsWith('.webp')) await reconcileWebp(entry.name);
    }
    console.log('Reconciled existing WebPs', { cloned });
    await processFiles(entries);
    console.log({ converted, cloned, interrupted: stop });
    if (stop) process.exitCode = 130;
} finally {
    journal.close();
    mirror.close();
    await store.close();
}
