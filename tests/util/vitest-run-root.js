import { closeRunRoot, openRunRoot } from './temp-run-root.js';

/**
 * Vitest global setup: opens the run root and provides it as `inject('testTmpdir')`; teardown closes it if this
 * process opened it.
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
