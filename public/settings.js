import { setting } from '../packages/features/settings/setting.js';

// Settings read by script.js: the first-run flag.

export const FIRST_RUN = setting('firstRun', { state: true });
