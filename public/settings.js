import { setting } from '../packages/areas/settings/setting.js';

// The settings script.js reads: whether the app runs the first time, and the side panels.

export const FIRST_RUN = setting('firstRun', { page: ['firstRun'] });
export const PANEL_LEFT_OPEN = setting('panel/left/open', { view: true, editsAt: 'first', default: false });
export const PANEL_LEFT_PINNED = setting('panel/left/pinned', { view: true, editsAt: 'first', default: false });
export const PANEL_RIGHT_OPEN = setting('panel/right/open', { view: true, editsAt: 'first', default: false });
export const PANEL_RIGHT_PINNED = setting('panel/right/pinned', { view: true, editsAt: 'first', default: false });
export const PANEL_CHAR_INFO_OPEN = setting('panel/char_info/open', { view: true, editsAt: 'first', default: false });
export const PANEL_CHAR_INFO_PINNED = setting('panel/char_info/pinned', { view: true, editsAt: 'first', default: false });
