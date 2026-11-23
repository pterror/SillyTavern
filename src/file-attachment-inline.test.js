import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';

import { appendFileAttachments, readFileAttachment } from './file-attachment-inline.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';

function makeFilesDir() {
    const root = fs.mkdtempSync(path.join(testTmpdir(), 'st-file-attachment-inline-test-'));
    const filesDir = path.join(root, 'user', 'files');
    fs.mkdirSync(filesDir, { recursive: true });
    return { root, files: filesDir };
}

test('appendFileAttachments leaves the text unchanged without extra.files', async () => {
    const result = await appendFileAttachments({}, 'hello world', { directories: makeFilesDir() });
    assert.equal(result, 'hello world');
});

test('appendFileAttachments leaves the text unchanged without extra', async () => {
    assert.equal(await appendFileAttachments(undefined, 'hi', {}), 'hi');
    assert.equal(await appendFileAttachments(null, 'hi', {}), 'hi');
});

test('appendFileAttachments leaves the text unchanged for an empty extra.files', async () => {
    const result = await appendFileAttachments({ files: [] }, 'hello world', { directories: makeFilesDir() });
    assert.equal(result, 'hello world');
});

test('appendFileAttachments uses a set .text without reading the file', async () => {
    const directories = makeFilesDir();
    const extra = { files: [{ text: 'inline file text', url: '/user/files/does-not-exist.txt' }] };
    const result = await appendFileAttachments(extra, 'the message', { directories });
    assert.equal(result, 'inline file text\n\nthe message');
});

test('appendFileAttachments reads a file given only its .url', async () => {
    const directories = makeFilesDir();
    fs.writeFileSync(path.join(directories.files, 'abc123.txt'), 'content from disk');
    const extra = { files: [{ url: '/user/files/abc123.txt' }] };
    const result = await appendFileAttachments(extra, 'the message', { directories });
    assert.equal(result, 'content from disk\n\nthe message');
});

test('appendFileAttachments joins files with \\n\\n in order', async () => {
    const directories = makeFilesDir();
    fs.writeFileSync(path.join(directories.files, 'first.txt'), 'FIRST');
    fs.writeFileSync(path.join(directories.files, 'second.txt'), 'SECOND');
    const extra = {
        files: [
            { url: '/user/files/first.txt' },
            { text: 'MIDDLE' },
            { url: '/user/files/second.txt' },
        ],
    };
    const result = await appendFileAttachments(extra, 'the message', { directories });
    assert.equal(result, 'FIRST\n\nMIDDLE\n\nSECOND\n\nthe message');
});

test('appendFileAttachments skips a missing file among several', async () => {
    const directories = makeFilesDir();
    fs.writeFileSync(path.join(directories.files, 'exists.txt'), 'EXISTS');
    const extra = {
        files: [
            { url: '/user/files/exists.txt' },
            { url: '/user/files/does-not-exist.txt' },
        ],
    };
    const result = await appendFileAttachments(extra, 'the message', { directories });
    assert.equal(result, 'EXISTS\n\nthe message');
});

test('appendFileAttachments leaves the message unchanged when all files are missing', async () => {
    const directories = makeFilesDir();
    const extra = {
        files: [
            { url: '/user/files/missing-one.txt' },
            { url: '/user/files/missing-two.txt' },
        ],
    };
    const result = await appendFileAttachments(extra, 'the message', { directories });
    assert.equal(result, 'the message');
});

test('readFileAttachment returns undefined for a missing url', async () => {
    const directories = makeFilesDir();
    assert.equal(await readFileAttachment(undefined, { directories }), undefined);
    assert.equal(await readFileAttachment('', { directories }), undefined);
});

test('readFileAttachment returns undefined when directories.files is missing', async () => {
    assert.equal(await readFileAttachment('/user/files/x.txt', {}), undefined);
    assert.equal(await readFileAttachment('/user/files/x.txt', { directories: {} }), undefined);
});

test('readFileAttachment returns undefined for an unreadable file', async () => {
    const directories = makeFilesDir();
    const result = await readFileAttachment('/user/files/nope.txt', { directories });
    assert.equal(result, undefined);
});

test('readFileAttachment rejects a path escaping directories.files', async () => {
    const directories = makeFilesDir();
    fs.writeFileSync(path.join(directories.root, 'secret.txt'), 'TOP SECRET');
    const result = await readFileAttachment('/user/files/../../secret.txt', { directories });
    assert.equal(result, undefined, 'path.basename() should strip the traversal segments, and the file should not be found inside directories.files');
});

test('readFileAttachment reads a real file', async () => {
    const directories = makeFilesDir();
    fs.writeFileSync(path.join(directories.files, 'real.txt'), 'REAL CONTENT');
    const result = await readFileAttachment('/user/files/real.txt', { directories });
    assert.equal(result, 'REAL CONTENT');
});
