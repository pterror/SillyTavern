// `node --test` runs a `--require` preload in its runner as well as in each test file's process, and an `--import` only
// in the latter. Required in the runner, this opens the run's root there, so the run has one root, owned by the runner,
// and the runner's children are bound to it. The test files' processes load `node-test-temp-root.js` by `--import`:
// a module required as ESM there breaks `mock.module`.
if (!process.env.NODE_TEST_CONTEXT) {
    require('./node-test-temp-root.js');
}
