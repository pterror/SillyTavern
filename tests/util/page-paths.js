// Preloaded into the page's unit tests (tests/bunfig.toml): the page's absolute imports, which the server serves, resolved
// to the files they name.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { plugin } from 'bun';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

plugin({
    name: 'page-paths',
    setup(build) {
        build.onResolve({ filter: /^\/scripts\// }, args => ({ path: path.join(repoRoot, 'public', args.path) }));
        build.onResolve({ filter: /^\/ui\/entry\.js$/ }, () => ({ path: path.join(repoRoot, 'tests', 'util', 'ui-entry-stub.js') }));
    },
});
