/**
 * @typedef {object} ReasoningSettings
 * @property {string} name the reasoning template's name
 * @property {boolean} auto_parse
 * @property {boolean} add_to_prompts
 * @property {boolean} auto_expand
 * @property {boolean} show_hidden
 * @property {string} prefix
 * @property {string} suffix
 * @property {string} separator
 * @property {number} max_additions
 * @property {Record<string, any>} [extensions]
 */

/** @type {Readonly<ReasoningSettings>} */
export const DEFAULT_REASONING_SETTINGS = Object.freeze({
    name: 'Think XML',
    auto_parse: false,
    add_to_prompts: false,
    auto_expand: false,
    show_hidden: false,
    prefix: '<think>',
    suffix: '</think>',
    separator: '\n',
    max_additions: 1,
});
