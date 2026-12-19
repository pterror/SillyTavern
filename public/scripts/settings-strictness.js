// When true, reading an undeclared setting throws (strict-settings.js). Enabled by ST_STRICT_SETTINGS=1, which the
// test harness sets. The server serves the page its own value of this module.
export const STRICT = globalThis.process?.env?.ST_STRICT_SETTINGS === '1';
