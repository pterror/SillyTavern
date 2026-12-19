// Preloaded into every `bun test` run (bunfig.toml): opens the run root (removed on exit by the process that opened
// it), guards DATA_ROOT to it, and limits outgoing requests to loopback.
import { closeRunRoot, guardDataRoot, openRunRoot } from './temp-run-root.js';
import './outgoing-loopback-only.js';

// Strict settings under test (public/scripts/settings-strictness.js); spawned servers inherit it.
process.env.ST_STRICT_SETTINGS = '1';

const openedHere = !process.env.ST_TEST_RUN_ROOT;
const runRoot = openRunRoot('bun-test');
if (openedHere) {
    process.on('exit', () => closeRunRoot(runRoot));
}
guardDataRoot(runRoot);
