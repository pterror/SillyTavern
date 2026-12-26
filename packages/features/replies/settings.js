import { choice, line, number, option, setting, text, toggle } from '../settings/setting.js';

// Who replies in a chat, and whose definitions a prompt has. Values of `REPLIES_CHOOSING` and `REPLIES_DEFINITIONS` are
// read by src/present.js and src/next-speakers.js.

export const REPLIES_CHOOSING = setting('replies/choosing', {
    label: text`Reply Strategy`,
    control: choice([
        option('natural', text`Natural order`),
        option('list', text`List order`),
        option('pooled', text`Pooled order`),
        option('manual', text`Manual`),
    ]),
    tags: ['chat'],
    default: 'natural',
});
export const REPLIES_ALLOW_SELF = setting('replies/allow_self', {
    label: text`Allow self responses`,
    control: toggle(),
    tags: ['chat'],
    default: false,
});
export const REPLIES_DEFINITIONS = setting('replies/definitions', {
    label: text`Generation Handling Mode`,
    control: choice([
        option('speaker', text`Swap character cards`),
        option('unmuted', text`Join character cards (exclude muted)`),
        option('everyone', text`Join character cards (include muted)`),
    ]),
    tags: ['chat'],
    default: 'speaker',
});
export const REPLIES_DEFINITIONS_PREFIX = setting('replies/definitions_prefix', {
    label: text`Join Prefix`,
    control: line(),
    tags: ['chat'],
    default: '',
});
export const REPLIES_DEFINITIONS_SUFFIX = setting('replies/definitions_suffix', {
    label: text`Join Suffix`,
    control: line(),
    tags: ['chat'],
    default: '',
});
export const REPLIES_AUTOMATIC_DELAY = setting('replies/automatic_delay', {
    label: text`Auto Mode delay`,
    control: number(1),
    tags: ['chat'],
    default: 5,
});
