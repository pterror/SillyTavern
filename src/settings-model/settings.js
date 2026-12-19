import { setting } from '../../packages/areas/settings/setting.js';

// Read by regex.js (REGEX_*) and book-choices.js (WORLD_INFO_BOOKS).

export const REGEX_GLOBAL = setting('regex/global', { regex: 'global' });
export const REGEX_SCOPED = setting('regex/scoped', { regex: 'scoped' });
export const REGEX_PRESET = setting('regex/preset', { regex: 'preset' });
export const WORLD_INFO_BOOKS = setting('world_info/books', { page: ['world_info_settings.world_info'], family: 'worldInfo' });
