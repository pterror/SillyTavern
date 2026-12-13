/** The prefix of the settings that say how the page is shown: which tab, drawer or panel is open, a list's filters. */
export const VIEW_PREFIX = 'view/';

/** The background a device shows and how it lists them: each device's own, else the account's. */
export const BACKGROUND_ORDER = Object.freeze(['device', 'user']);

/** The settings of the backgrounds area, each named `background.<field>`. */
export const BACKGROUND_FIELDS = Object.freeze(['name', 'fitting', 'animatedThumbnails', 'sortOrder', 'tileSize']);

const BACKGROUND_SCHEMA = Object.freeze({ order: BACKGROUND_ORDER });

/**
 * By name: a key ending in `/` is the schema of every name under it, the longest that matches, else a key is one
 * setting's.
 * @type {Readonly<Record<string, import('./settings-cascade.js').Schema>>}
 */
const SCHEMAS = Object.freeze({
    [VIEW_PREFIX]: Object.freeze({ editsAt: 'first' }),
    ...Object.fromEntries(BACKGROUND_FIELDS.map(field => [`background.${field}`, BACKGROUND_SCHEMA])),
    'power_user.play_message_sound': Object.freeze({ default: false }),
    'power_user.play_sound_unfocused': Object.freeze({ default: true }),
    'power_user.media_volume': Object.freeze({ default: 50 }),
    'power_user.media_autoplay': Object.freeze({ default: false }),
    'power_user.forbid_external_media': Object.freeze({ default: true }),
    'power_user.external_media_allowed_overrides': Object.freeze({ default: Object.freeze([]) }),
    'power_user.external_media_forbidden_overrides': Object.freeze({ default: Object.freeze([]) }),
    'power_user.stream_fade_in': Object.freeze({ default: false }),
    'power_user.aux_field': Object.freeze({ default: 'character_version' }),
    'power_user.streaming_fps': Object.freeze({ default: 30 }),
    'power_user.smooth_streaming': Object.freeze({ default: false }),
    'power_user.smooth_streaming_no_think': Object.freeze({ default: false }),
    'power_user.smooth_streaming_speed': Object.freeze({ default: 50 }),
    'power_user.send_on_enter': Object.freeze({ default: 0 }),
    'power_user.continue_on_send': Object.freeze({ default: false }),
    'power_user.auto_save_msg_edits': Object.freeze({ default: false }),
    'power_user.confirm_message_delete': Object.freeze({ default: true }),
    'power_user.always_allow_custom_css': Object.freeze({ default: false }),
    'power_user.image_overswipe': Object.freeze({ default: 'generate' }),
    'power_user.enable_md_hotkeys': Object.freeze({ default: false }),
    'power_user.editor_toolbar': Object.freeze({ default: Object.freeze([]) }),
    'power_user.auto_continue': Object.freeze({ combine: 'merge', default: Object.freeze({ enabled: false, allow_chat_completions: false, target_length: 400 }) }),
    'power_user.auto_swipe': Object.freeze({ default: false }),
    'power_user.auto_swipe_minimum_length': Object.freeze({ default: 0 }),
    'power_user.auto_swipe_blacklist': Object.freeze({ default: Object.freeze([]) }),
    'power_user.auto_swipe_blacklist_threshold': Object.freeze({ default: 2 }),
});

/**
 * @param {string} name
 * @returns {import('./settings-cascade.js').Schema | undefined}
 */
export function schemaOf(name) {
    if (Object.hasOwn(SCHEMAS, name)) return SCHEMAS[name];
    for (let end = name.lastIndexOf('/'); end !== -1; end = name.lastIndexOf('/', end - 1)) {
        const prefix = name.slice(0, end + 1);
        if (Object.hasOwn(SCHEMAS, prefix)) return SCHEMAS[prefix];
        if (end === 0) break;
    }
    return undefined;
}
