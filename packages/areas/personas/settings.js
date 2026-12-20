import { choice, number, option, pick, setting, text } from '../settings/setting.js';

// Persona settings, in display order.

export const PERSONA = setting('persona', {
    label: text`Persona`,
    control: pick('personas'),
    tags: ['personas'],
});
// Personas page options; values follow @st/personas' SORT_ORDERS and TILE_SIZE.
export const PERSONA_SORT_ORDER = setting('persona/sort_order', {
    label: text`Sort order`,
    control: choice([option('az', text`A to Z`), option('za', text`Z to A`)]),
    tags: ['personas'],
    default: 'az',
});
// Unset: one column.
export const PERSONA_TILE_SIZE = setting('persona/tile_size', {
    label: text`Tile size`,
    control: number(80, 480),
    tags: ['personas'],
    unit: text`px`,
    help: text`Leave unset for one column.`,
});
