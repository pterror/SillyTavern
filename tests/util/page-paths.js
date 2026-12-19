// Preloaded into page unit tests (tests/bunfig.toml): resolves the page's server-absolute imports (`/scripts/...`,
// `/ui/entry.js`) to files in the repo.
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
