/**
 * What the server shows in place of the app when it can't run. Imports nothing but Node's own modules, so that it works
 * when packages are missing.
 */

import fs from 'node:fs';
import http from 'node:http';
import { parseArgs } from 'node:util';

/**
 * @typedef {object} StartProblem
 * @property {string} title
 * @property {string} what
 * @property {string[]} steps what the user can do, in order
 * @property {string} [details] the error's own words
 */

const ESCAPES = /** @type {Record<string, string>} */ ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' });
/** @param {string} text */
const escaped = text => text.replace(/[&<>]/g, c => ESCAPES[c]);

/** @param {StartProblem} problem */
function pageOf({ title, what, steps, details }) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escaped(title)}</title>
<style>
:root { color-scheme: light dark; }
body { max-width: 40rem; margin: 10vh auto; padding: 0 1rem; font: 1rem/1.5 system-ui, sans-serif; overflow-wrap: anywhere; }
h1 { font-size: 1.4rem; }
li { margin-block: 0.4rem; }
</style>
</head>
<body>
<h1>${escaped(title)}</h1>
<p>${escaped(what)}</p>
<ol>
${steps.map(step => `<li>${escaped(step)}</li>`).join('\n')}
</ol>
${details ? `<details><summary>Details</summary><p><code>${escaped(details)}</code></p></details>` : ''}
</body>
</html>
`;
}

/**
 * @param {import('node:http').ServerResponse} response
 * @param {StartProblem} problem
 */
export function sendProblem(response, problem) {
    response.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(pageOf(problem));
}

/**
 * Shows `problem` to this computer only, where the app's own server can't be set up.
 * @param {StartProblem} problem
 * @param {number} port
 */
export function serveProblem(problem, port) {
    http.createServer((_request, response) => sendProblem(response, problem))
        .on('error', error => console.error(error.message))
        .listen(port, '127.0.0.1', () => console.error(`Also shown at http://127.0.0.1:${port}/`));
}

/**
 * @param {Error} error
 * @returns {StartProblem}
 */
export function engineProblem({ message }) {
    return {
        title: 'The storage engine is missing',
        what: 'SillyTavern reads and writes your data with a part that is made for each version and kind of computer. It could not be downloaded or built. Your data was not touched.',
        steps: [
            'Stop the server.',
            'Connect to the internet, so that it can be downloaded, or install Rust (cargo), so that it can be built here.',
            'Start the server again. The version you used before still starts without either.',
        ],
        details: message,
    };
}

/**
 * @param {Error} error why an account's store doesn't open
 * @returns {StartProblem}
 */
export function storeProblem({ message }) {
    const [, found, read] = message.match(/ is in format (\d+), and this version reads only format (\d+)/) ?? [];
    const isNewer = Number(found) > Number(read);
    if (isNewer) {
        return {
            title: 'Your data is from a newer version',
            what: 'This version of SillyTavern can\'t read your data, because a newer version wrote it. Nothing in it was changed.',
            steps: ['Stop the server.', 'Start the newer version again, or put back the data you had with this one.'],
            details: message,
        };
    }
    if (found !== undefined || message.includes('in a format it doesn\'t name')) {
        return {
            title: 'Your data is from an earlier version',
            what: 'This version of SillyTavern can\'t read your data yet, because an earlier version wrote it. Nothing in it was changed.',
            steps: [
                'Stop the server.',
                'Convert your data for this version and put the converted data in its place. Or start the version you used before, which still reads it.',
                'Start the server again.',
            ],
            details: message,
        };
    }
    return {
        title: 'Your data can\'t be opened',
        what: 'SillyTavern is running, but it can\'t open your data. The details below say why.',
        steps: ['If another SillyTavern is running with the same data, stop it.', 'Load this page again.', 'If this stays, stop the server and look at the end of its log.'],
        details: message,
    };
}

/** @type {StartProblem} */
export const PACKAGES_PROBLEM = {
    title: 'Some packages are missing',
    what: 'SillyTavern needs packages that are not installed, or not in the versions it needs. Your data was not touched.',
    steps: ['Stop the server.', 'Connect to the internet and start it with start.sh or Start.bat, which install the packages.', 'If this page comes back, run "bun install --frozen-lockfile" in the folder of SillyTavern and start it again.'],
};

/**
 * @param {any} error what an import failed with
 * @returns {boolean} whether a package isn't installed, and not one of the app's own files
 */
export function isPackageMissing({ code, message }) {
    return code === 'ERR_MODULE_NOT_FOUND' && message.startsWith('Cannot find package');
}

/**
 * The port the server would listen on, read without the packages that otherwise parse the arguments and config.yaml.
 * @param {string[]} argv
 * @returns {number}
 */
export function configuredPort(argv) {
    const { values } = parseArgs({ args: argv.slice(2), options: { port: { type: 'string' }, configPath: { type: 'string' } }, strict: false, allowPositionals: true });
    if (Number(values.port)) return Number(values.port);
    const config = fs.existsSync(String(values.configPath ?? 'config.yaml')) ? fs.readFileSync(String(values.configPath ?? 'config.yaml'), 'utf8') : '';
    return Number(config.match(/^port:\s*(\d+)/m)?.[1] ?? 8000);
}
