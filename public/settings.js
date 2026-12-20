import { setting } from '../packages/features/settings/setting.js';

// Settings read by script.js: first-run flag and side panel state.

export const FIRST_RUN = setting('firstRun', { state: true });
export const PANEL_LEFT_OPEN = setting('panel/left/open', { default: false, editsAt: 'first', view: true });
export const PANEL_LEFT_PINNED = setting('panel/left/pinned', { default: false, editsAt: 'first', view: true });
export const PANEL_CHAR_INFO_OPEN = setting('panel/char_info/open', { default: false, editsAt: 'first', view: true });
export const PANEL_CHAR_INFO_PINNED = setting('panel/char_info/pinned', { default: false, editsAt: 'first', view: true });
