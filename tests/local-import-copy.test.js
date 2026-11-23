import { afterEach, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { testTmpdir } from './util/temp-run-root.js';

/** @type {typeof import('../src/local-import-copy.js')} */
let localImportCopy;

const getConfigValueMock = jest.fn((_key, defaultValue) => defaultValue);
const reflinkFileMock = jest.fn();

jest.unstable_mockModule('../src/util.js', () => ({
    getConfigValue: getConfigValueMock,
}));

jest.unstable_mockModule('@reflink/reflink', () => ({
    reflinkFile: reflinkFileMock,
}));

beforeAll(async () => {
    localImportCopy = await import('../src/local-import-copy.js');
});

describe('copyCharacterFile', () => {
    let tempDir;
    let sourcePath;
    let targetPath;

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(testTmpdir(), 'st-local-import-copy-'));
        sourcePath = path.join(tempDir, 'source.png');
        targetPath = path.join(tempDir, 'target.png');
        fs.writeFileSync(sourcePath, 'character-bytes');

        getConfigValueMock.mockClear();
        getConfigValueMock.mockImplementation((_key, defaultValue) => defaultValue);

        reflinkFileMock.mockReset();
        reflinkFileMock.mockRejectedValue(new Error('reflink not supported on this filesystem'));
    });

    afterEach(() => {
        jest.restoreAllMocks();
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    test('reflinks the file when reflink succeeds', async () => {
        const linkSpy = jest.spyOn(fsPromises, 'link');
        const copyFileSpy = jest.spyOn(fsPromises, 'copyFile');
        reflinkFileMock.mockImplementationOnce(async (src, dst) => {
            fs.copyFileSync(src, dst);
            return 0;
        });

        await localImportCopy.copyCharacterFile(sourcePath, targetPath);

        expect(reflinkFileMock).toHaveBeenCalledWith(sourcePath, targetPath);
        expect(linkSpy).not.toHaveBeenCalled();
        expect(copyFileSpy).not.toHaveBeenCalled();
        expect(fs.readFileSync(targetPath, 'utf8')).toBe('character-bytes');
    });

    test('hardlinks the file when reflink fails', async () => {
        await localImportCopy.copyCharacterFile(sourcePath, targetPath);

        expect(fs.readFileSync(targetPath, 'utf8')).toBe('character-bytes');
        expect(fs.statSync(sourcePath).ino).toBe(fs.statSync(targetPath).ino);
    });

    test('falls back to a copy on EXDEV by default', async () => {
        const exdevError = Object.assign(new Error('cross-device link'), { code: 'EXDEV' });
        jest.spyOn(fsPromises, 'link').mockRejectedValueOnce(exdevError);

        await localImportCopy.copyCharacterFile(sourcePath, targetPath);

        expect(getConfigValueMock).toHaveBeenCalledWith('localImport.allowCrossDeviceCopyFallback', true, 'boolean');
        expect(fs.readFileSync(targetPath, 'utf8')).toBe('character-bytes');
        expect(fs.statSync(sourcePath).ino).not.toBe(fs.statSync(targetPath).ino);
    });

    test('throws on EXDEV when the copy fallback is disabled', async () => {
        const exdevError = Object.assign(new Error('cross-device link'), { code: 'EXDEV' });
        jest.spyOn(fsPromises, 'link').mockRejectedValueOnce(exdevError);
        const copyFileSpy = jest.spyOn(fsPromises, 'copyFile');
        getConfigValueMock.mockImplementation(() => false);

        await expect(localImportCopy.copyCharacterFile(sourcePath, targetPath)).rejects.toBe(exdevError);
        expect(copyFileSpy).not.toHaveBeenCalled();
        expect(fs.existsSync(targetPath)).toBe(false);
    });

    test('propagates a hardlink EEXIST without copying', async () => {
        fs.writeFileSync(targetPath, 'already-here');
        const copyFileSpy = jest.spyOn(fsPromises, 'copyFile');

        await expect(localImportCopy.copyCharacterFile(sourcePath, targetPath)).rejects.toMatchObject({ code: 'EEXIST' });
        expect(copyFileSpy).not.toHaveBeenCalled();
        expect(fs.readFileSync(targetPath, 'utf8')).toBe('already-here');
    });
});
