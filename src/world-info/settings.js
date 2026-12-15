import { setting } from '../../packages/areas/settings/setting.js';

// The settings the lorebook editor reads (worldbuilding-worlds.js).

// The world the lorebook editor last showed, by its key, which it opens to next: the user's, wherever it was opened.
export const WORLD_INFO_LAST_OPENED = setting('world_info/last_opened', { view: true, default: '' });
