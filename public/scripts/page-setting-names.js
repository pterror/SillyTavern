// Settings the page reads by name through the per-tab cascade (`/api/settings/state`) instead of from the saved
// settings object. Moving a settings area here means moving all of its reads, writes and controls with it.

const MESSAGE_SOUND = Object.freeze(['play_message_sound', 'play_sound_unfocused']);

const AUTO_SWIPE = Object.freeze(['auto_swipe', 'auto_swipe_minimum_length', 'auto_swipe_blacklist', 'auto_swipe_blacklist_threshold']);

const AUTO_CONTINUE = Object.freeze(['auto_continue']);

const MEDIA = Object.freeze(['media_volume', 'media_autoplay']);

const EXTERNAL_MEDIA = Object.freeze(['forbid_external_media', 'external_media_allowed_overrides', 'external_media_forbidden_overrides']);

const STREAMING = Object.freeze(['stream_fade_in', 'streaming_fps']);

const SENDING = Object.freeze(['send_on_enter', 'continue_on_send']);

const AUTO_SAVE_EDITS = Object.freeze(['auto_save_msg_edits']);

const CONFIRM_DELETE = Object.freeze(['confirm_message_delete']);

const CARD_STYLES = Object.freeze(['always_allow_custom_css']);

const KEYS = Object.freeze(['enable_md_hotkeys']);

const EDITOR_TOOLBAR = Object.freeze(['editor_toolbar']);

export const PAGE_SETTINGS = Object.freeze(['aux_field', ...EDITOR_TOOLBAR, ...KEYS, ...CARD_STYLES, ...CONFIRM_DELETE, ...AUTO_SAVE_EDITS, ...MESSAGE_SOUND, ...AUTO_SWIPE, ...AUTO_CONTINUE, ...MEDIA, ...EXTERNAL_MEDIA, ...STREAMING, ...SENDING]);
