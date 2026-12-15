import { pageDefaults } from './setting-schemas.js';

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

/** The settings' defaults, as their schema entries give them, and the template the app selects. */
export const DEFAULT_REASONING_SETTINGS = /** @type {Readonly<ReasoningSettings>} */ (Object.freeze({ name: 'Think XML', ...pageDefaults('power_user.reasoning') }));
