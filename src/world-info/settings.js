import { setting } from '../../packages/features/settings/setting.js';

// Read by the lorebook editor (worldbuilding-worlds.js).

// Book key the editor reopens to; per user, not per tab or device.
export const WORLD_INFO_LAST_OPENED = setting('world_info/last_opened', { default: '', view: true });
