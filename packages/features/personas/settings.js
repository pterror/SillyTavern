import { choice, number, option, pick, setting, text } from '../settings/setting.js';

// Whom the user plays and where that character's description goes, in display order.

// Value: the character's id.
export const PERSONA = setting('persona', {
    label: text`Persona`,
    control: pick('personas'),
    tags: ['personas'],
});
// Stated on a character, it holds while the user plays them. Values: `PERSONA_POSITION`.
export const PERSONA_DESCRIPTION_POSITION = setting('persona/description_position', {
    label: text`Description position`,
    control: choice([
        option('prompt', text`In Story String / Prompt Manager`),
        option('before_note', text`Top of Author’s Note`),
        option('after_note', text`Bottom of Author’s Note`),
        option('chat', text`At Depth`),
        option('none', text`None (disabled)`),
    ]),
    tags: ['personas'],
    default: 'prompt',
});
export const PERSONA_DESCRIPTION_DEPTH = setting('persona/description_depth', {
    label: text`Description depth`,
    control: number(0),
    tags: ['personas'],
    default: 2,
});
export const PERSONA_DESCRIPTION_ROLE = setting('persona/description_role', {
    label: text`Description role`,
    control: choice([
        option('system', text`System`),
        option('user', text`User`),
        option('assistant', text`Assistant`),
    ]),
    tags: ['personas'],
    default: 'system',
});
// Personas page options; values follow @st/personas' SORT_ORDERS.
export const PERSONA_SORT_ORDER = setting('persona/sort_order', {
    label: text`Sort order`,
    control: choice([option('az', text`A to Z`), option('za', text`Z to A`)]),
    tags: ['personas'],
    default: 'az',
});
