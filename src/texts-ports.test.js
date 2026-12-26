import { expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { testTmpdir } from '../tests/util/temp-run-root.js';
import { textsPorts } from './texts-ports.js';

function stand() {
    const root = fs.mkdtempSync(path.join(testTmpdir(), 'st-texts-ports-'));
    const files = path.join(root, 'user', 'files');
    fs.mkdirSync(files, { recursive: true });
    const context = /** @type {import('@st/server-ui').ViewContext} */ (/** @type {any} */ ({ user: { handle: 'u', directories: { root, files } } }));
    return { root, files, context, file: path.join(root, 'editor-presets.json') };
}

test('presets: none without a file, then what was written; a file that can\'t be read isn\'t taken for none', async () => {
    const { context, file } = stand();
    expect(await textsPorts.presets.read(context)).toEqual({ presets: [], lists: [] });
    expect(fs.existsSync(file)).toBe(false);
    const presets = { presets: [{ id: '1', name: 'Dashes', find: '—', flags: 'g', replace: '-' }], lists: [{ id: '2', name: 'All', presetIds: ['1'] }] };
    await textsPorts.presets.write(context, presets);
    expect(await textsPorts.presets.read(context)).toEqual(presets);
    fs.writeFileSync(file, '{');
    await expect(textsPorts.presets.read(context)).rejects.toThrow('not valid JSON');
});

test('images: kept in the user\'s files, never over another, and only as a file that may be there', async () => {
    const { root, files, context } = stand();
    const upload = path.join(root, 'upload');
    fs.writeFileSync(upload, 'cat');
    expect(await textsPorts.keepImage(context, upload, 'a.png')).toBe('/user/files/a.png');
    expect(fs.readFileSync(path.join(files, 'a.png'), 'utf8')).toBe('cat');
    await expect(textsPorts.keepImage(context, upload, 'a.png')).rejects.toThrow('EEXIST');
    await expect(textsPorts.keepImage(context, upload, 'a.html')).rejects.toThrow();
    await expect(textsPorts.keepImage(context, upload, '../a.png')).rejects.toThrow();
});
