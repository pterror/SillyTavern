import './node-test-servers.js';
import { closeRunRoot, guardDataRoot, openRunRoot } from './temp-run-root.js';

const openedHere = !process.env.ST_TEST_RUN_ROOT;
const runRoot = openRunRoot('node-test');
if (openedHere) {
    process.on('exit', () => closeRunRoot(runRoot));
}
guardDataRoot(runRoot);
