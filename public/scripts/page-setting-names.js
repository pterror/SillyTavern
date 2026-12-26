import { THEME_FIELDS } from './theme-fields.js';

// Settings the page reads by name through the per-tab cascade (`/api/settings/state`) instead of from the saved
// settings object. Moving a settings area here means moving all of its reads, writes and controls with it.

const MESSAGE_SOUND = Object.freeze(['play_message_sound', 'play_sound_unfocused']);

const AUTO_SWIPE = Object.freeze(['auto_swipe', 'auto_swipe_minimum_length', 'auto_swipe_blacklist', 'auto_swipe_blacklist_threshold']);

const AUTO_CONTINUE = Object.freeze(['auto_continue']);

const STREAMING = Object.freeze(['streaming_fps']);

const SENDING = Object.freeze(['send_on_enter', 'continue_on_send']);

const AUTO_SAVE_EDITS = Object.freeze(['auto_save_msg_edits']);

const CONFIRM_DELETE = Object.freeze(['confirm_message_delete']);

const CARD_STYLES = Object.freeze(['always_allow_custom_css']);

const KEYS = Object.freeze(['enable_md_hotkeys']);

const EDITOR_TOOLBAR = Object.freeze(['editor_toolbar']);

export const PAGE_SETTINGS = Object.freeze(['aux_field', ...EDITOR_TOOLBAR, ...KEYS, ...CARD_STYLES, ...CONFIRM_DELETE, ...AUTO_SAVE_EDITS, ...MESSAGE_SOUND, ...AUTO_SWIPE, ...AUTO_CONTINUE, ...STREAMING, ...SENDING]);

/** Keys of `power_user` that the page neither holds nor saves: the new page applies and stores these settings by name. */
export const APPLIED_KEYS = Object.freeze([
    ...THEME_FIELDS, 'tab_icons_only', 'media_volume', 'media_autoplay', 'stream_fade_in',
    'forbid_external_media', 'external_media_allowed_overrides', 'external_media_forbidden_overrides',
]);
