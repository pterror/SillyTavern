// Preloaded into every `bun test` run (bunfig.toml): the run's root, opened by the first file's global and removed when
// the process exits, its data root as every test's, and outgoing requests limited to this machine.
import { closeRunRoot, guardDataRoot, openRunRoot } from './temp-run-root.js';
import './outgoing-loopback-only.js';

// Settings are strict under test (public/scripts/settings-strictness.js), in this process and the servers it starts.
process.env.ST_STRICT_SETTINGS = '1';

const openedHere = !process.env.ST_TEST_RUN_ROOT;
const runRoot = openRunRoot('bun-test');
if (openedHere) {
    process.on('exit', () => closeRunRoot(runRoot));
}
guardDataRoot(runRoot);
