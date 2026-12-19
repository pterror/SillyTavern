import { setting } from '../settings/setting.js';

// Persona settings, in display order.

export const PERSONA = setting('persona', { page: ['persona'], subject: 'persona' });
// Personas page options; values follow @st/personas' SORT_ORDERS and TILE_SIZE.
export const PERSONA_SORT_ORDER = setting('persona/sort_order', {
    page: ['personas.sortOrder'],
    subject: 'persona',
    default: 'az',
    label: 'Sort order',
    kind: 'select',
    element: 'setting_persona_sort_order',
    options: [
        { value: 'az', label: 'A-Z' },
        { value: 'za', label: 'Z-A' },
    ],
});
// Unset: one column.
export const PERSONA_TILE_SIZE = setting('persona/tile_size', {
    page: ['personas.tileSize'],
    subject: 'persona',
    label: 'Tile size (px)',
    kind: 'number',
    element: 'setting_persona_tile_size',
    min: 80,
    max: 480,
    step: 1,
    whole: true,
});
