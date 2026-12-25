import { expect, test } from 'bun:test';

import { configuredPort, isPackageMissing, storeProblem } from './start-problem.js';

test('tells an earlier store from a newer one, and from one that fails otherwise', () => {
    const problem = (/** @type {string} */ message) => storeProblem(new Error(message)).title;
    expect(problem('the store in /x is in format 2, and this version reads only format 7; nothing in it was changed')).toMatch('earlier version');
    expect(problem('the store in /x is in a format it doesn\'t name, as formats before 6 are, and this version reads only format 7; nothing in it was changed')).toMatch('earlier version');
    expect(problem('the store in /x is in format 8, and this version reads only format 7; nothing in it was changed')).toMatch('newer version');
    expect(problem('store in /x is already open (this or another process)')).toMatch('can\'t be opened');
});

test('knows a missing package', async () => {
    expect(isPackageMissing(await import(String('no-such-package-here')).catch(error => error))).toBe(true);
    expect(isPackageMissing(await import(String('./no-such-file.js')).catch(error => error))).toBe(false);
});

test('takes the port from the arguments', () => {
    expect(configuredPort(['bun', 'server.js', '--listen', '--port', '8123'])).toBe(8123);
    expect(configuredPort(['bun', 'server.js', '--configPath', '/no/such/file'])).toBe(8000);
});
