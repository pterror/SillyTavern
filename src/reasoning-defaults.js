import { pageDefaults } from './setting-schemas.js';

/**
 * @typedef {object} ReasoningSettings
 * @property {string} name reasoning template name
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

/** Schema defaults for `power_user.reasoning`, plus the default template name. */
export const DEFAULT_REASONING_SETTINGS = /** @type {Readonly<ReasoningSettings>} */ (Object.freeze({ name: 'Think XML', ...pageDefaults('power_user.reasoning') }));
