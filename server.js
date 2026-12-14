#!/usr/bin/env node
import path from 'node:path';
import { CommandLineParser } from './src/command-line.js';
import { serverDirectory } from './src/server-directory.js';

console.log(`Node version: ${process.version}. Running in ${process.env.NODE_ENV} environment. Server directory: ${serverDirectory}`);

if (!process.features.typescript) {
    console.error(`SillyTavern needs Node 22.18 or newer (this is ${process.version}).`);
    process.exit(1);
}

// process.report.getReport() reverse-resolves the peer of every open socket, which blocks the whole process for
// seconds per socket when the resolver doesn't answer; @reflink/reflink calls it when it first loads.
process.report.excludeNetwork = true;

// config.yaml will be set when parsing command line arguments
const cliArgs = new CommandLineParser().parse(process.argv);
// Absolute, as the chdir below would read a relative one: an account's `directories.root` is then the same string as
// the resolved root its store reports (`onUserStoreOpened`), so what keys a folder by its path string (model lists,
// group locks, `clientRelativePath`'s prefix) agrees whichever way a root came. Users are told apart by handle.
globalThis.DATA_ROOT = path.resolve(serverDirectory, cliArgs.dataRoot);
globalThis.COMMAND_LINE_ARGS = cliArgs;
process.chdir(serverDirectory);

try {
    await import('./src/server-main.js');
} catch (error) {
    console.error('A critical error has occurred while starting the server:', error);
}
