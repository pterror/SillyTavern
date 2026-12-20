import { setting } from '../packages/features/settings/setting.js';

// Settings read by tab-views.js. GREETING: the greeting shown in character info, stated at the character level.

export const GREETING = setting('greeting', { state: true });
