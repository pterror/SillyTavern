import { guardDataRoot } from './temp-run-root.js';

const runRoot = process.env.ST_TEST_RUN_ROOT;
if (!runRoot) {
    throw new Error('ST_TEST_RUN_ROOT is not set: jest-global-setup.js opens the run root');
}
guardDataRoot(runRoot);
