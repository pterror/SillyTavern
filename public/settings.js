import { setting } from '../packages/areas/settings/setting.js';

// Settings read by script.js: first-run flag and side panel state.

export const FIRST_RUN = setting('firstRun', { page: ['firstRun'] });
export const PANEL_LEFT_OPEN = setting('panel/left/open', { view: true, editsAt: 'first', default: false });
export const PANEL_LEFT_PINNED = setting('panel/left/pinned', { view: true, editsAt: 'first', default: false });
export const PANEL_CHAR_INFO_OPEN = setting('panel/char_info/open', { view: true, editsAt: 'first', default: false });
export const PANEL_CHAR_INFO_PINNED = setting('panel/char_info/pinned', { view: true, editsAt: 'first', default: false });
