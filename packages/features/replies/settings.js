import { choice, line, number, option, setting, text, toggle } from '../settings/setting.js';

// Who replies in a chat, and whose definitions a prompt has. Values of `REPLIES_CHOOSING` and `REPLIES_DEFINITIONS` are
// read by src/present.js and src/next-speakers.js.

export const REPLIES_CHOOSING = setting('replies/choosing', {
    label: text`Who replies`,
    control: choice([
        option('natural', text`Whoever is named, or by talkativeness`),
        option('list', text`Everyone, in order`),
        option('pooled', text`One who hasn’t spoken since you did`),
        option('manual', text`Only when asked`),
    ]),
    tags: ['chat'],
    default: 'natural',
});
export const REPLIES_ALLOW_SELF = setting('replies/allow_self', {
    label: text`Same character twice in a row`,
    control: toggle(),
    tags: ['chat'],
    default: false,
});
export const REPLIES_DEFINITIONS = setting('replies/definitions', {
    label: text`Characters described in the prompt`,
    control: choice([
        option('speaker', text`The one who replies`),
        option('unmuted', text`Everyone who isn’t muted`),
        option('everyone', text`Everyone present`),
    ]),
    tags: ['chat'],
    default: 'speaker',
});
export const REPLIES_DEFINITIONS_PREFIX = setting('replies/definitions_prefix', {
    label: text`Text before each description`,
    control: line(),
    tags: ['chat'],
    default: '',
});
export const REPLIES_DEFINITIONS_SUFFIX = setting('replies/definitions_suffix', {
    label: text`Text after each description`,
    control: line(),
    tags: ['chat'],
    default: '',
});
export const REPLIES_AUTOMATIC_DELAY = setting('replies/automatic_delay', {
    label: text`Seconds between automatic replies`,
    control: number(1),
    tags: ['chat'],
    default: 5,
});
