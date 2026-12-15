// Whether reading a setting nothing declares throws (strict-settings.js): on where the environment variable
// ST_STRICT_SETTINGS is 1, as the test harness sets it. The server serves the page this module's answer for its own
// environment.
export const STRICT = globalThis.process?.env?.ST_STRICT_SETTINGS === '1';
