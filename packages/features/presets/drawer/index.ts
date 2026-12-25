// Presets for old code: the preset list's access, and the browser's store of recently used presets the composition root
// keeps.
export { presetsCompat } from './compat.ts';
export type { PresetsCompat } from './compat.ts';
export type { PresetsView, UpstreamKind } from '../protocol.ts';
export { localStorageOrNull, recentStore } from './recent.ts';
