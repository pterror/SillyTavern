import { choice, option, pick, setting, text } from '../settings/setting.js';

// Persona settings, in display order.

export const PERSONA = setting('persona', {
    label: text`Persona`,
    control: pick('personas'),
    tags: ['personas'],
});
// Personas page options; values follow @st/personas' SORT_ORDERS.
export const PERSONA_SORT_ORDER = setting('persona/sort_order', {
    label: text`Sort order`,
    control: choice([option('az', text`A to Z`), option('za', text`Z to A`)]),
    tags: ['personas'],
    default: 'az',
});
