import { setting } from '../../packages/areas/settings/setting.js';

// The settings the settings model reads: the regex scripts each scope turns on (regex.js), the lorebooks chosen
// (book-choices.js).

export const REGEX_GLOBAL = setting('regex/global', { regex: 'global' });
export const REGEX_SCOPED = setting('regex/scoped', { regex: 'scoped' });
export const REGEX_PRESET = setting('regex/preset', { regex: 'preset' });
export const WORLD_INFO_BOOKS = setting('world_info/books', { page: ['world_info_settings.world_info'], family: 'worldInfo' });
