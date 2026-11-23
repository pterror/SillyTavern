import { closeRunRoot, openRunRoot } from './temp-run-root.js';

/**
 * Opens the run root, and provides it to the tests as `inject('testTmpdir')`.
 * @param {{ provide: (key: string, value: unknown) => void }} project
 */
export default function setup({ provide }) {
    const openedHere = !process.env.ST_TEST_RUN_ROOT;
    const runRoot = openRunRoot('vitest');
    provide('testTmpdir', runRoot);
    return () => {
        if (openedHere) closeRunRoot(runRoot);
    };
}
