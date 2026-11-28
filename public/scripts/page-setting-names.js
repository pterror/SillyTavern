// The settings the page reads by name, resolved for its tab, and states through the cascade (`/api/settings/state`)
// rather than holding them in the settings it saves whole. Each is named as the cascade names it, which for these is
// also its path in the saved settings. A settings area moves here with all its reads, writes and controls.

/** The sound a message plays when it arrives. */
const MESSAGE_SOUND = Object.freeze(['power_user.play_message_sound', 'power_user.play_sound_unfocused']);

/** Swiping a reply away as it arrives when it is too short or holds the listed words. */
const AUTO_SWIPE = Object.freeze(['power_user.auto_swipe', 'power_user.auto_swipe_minimum_length', 'power_user.auto_swipe_blacklist', 'power_user.auto_swipe_blacklist_threshold']);

/** Continuing a reply on its own while it is shorter than a target length. */
const AUTO_CONTINUE = Object.freeze(['power_user.auto_continue']);

/** The volume media in the chat starts at, and whether it plays as it is shown. */
const MEDIA = Object.freeze(['power_user.media_volume', 'power_user.media_autoplay']);

/** Whether media from other sites is shown: everywhere, and for the characters and groups listed. */
const EXTERNAL_MEDIA = Object.freeze(['power_user.forbid_external_media', 'power_user.external_media_allowed_overrides', 'power_user.external_media_forbidden_overrides']);

/** How a streamed reply is drawn: how often, smoothly, and fading in. */
const STREAMING = Object.freeze(['power_user.streaming_fps', 'power_user.smooth_streaming', 'power_user.smooth_streaming_no_think', 'power_user.smooth_streaming_speed', 'power_user.stream_fade_in']);

/** What Enter and an empty send do, and whether Continue and Impersonate have buttons by the chat box. */
const SENDING = Object.freeze(['power_user.send_on_enter', 'power_user.continue_on_send', 'power_user.quick_continue', 'power_user.quick_impersonate']);

/** Whether an edit of a message or a card's field saves itself as it is typed. */
const AUTO_SAVE_EDITS = Object.freeze(['power_user.auto_save_msg_edits']);

/** Whether deleting a message or a swipe asks first. */
const CONFIRM_DELETE = Object.freeze(['power_user.confirm_message_delete']);

/** Whether swiping on the chat swipes its last message. */
const GESTURES = Object.freeze(['power_user.gestures']);

/** Whether the chat scrolls to its end as messages arrive. */
const AUTO_SCROLL = Object.freeze(['power_user.auto_scroll_chat_to_bottom']);

/** Whether a group chat shows who speaks next. */
const GROUP_CHAT_QUEUE = Object.freeze(['power_user.show_group_chat_queue']);

/** Whether a card's styles are applied without asking, and kept while the messages holding them aren't shown. */
const CARD_STYLES = Object.freeze(['power_user.always_allow_custom_css', 'power_user.pin_styles']);

/** What swiping past the last image of a message does: generate another, or go back to the first. */
const IMAGE_OVERSWIPE = Object.freeze(['power_user.image_overswipe']);

/** Whether an API URL is used as given, rather than with the path its API is known to have. */
const RELAXED_API_URLS = Object.freeze(['power_user.relaxed_api_urls']);

/** Whether a field marked to is selected whole when it takes focus. */
const AUTO_SELECT_INPUT = Object.freeze(['power_user.enable_auto_select_input']);

/** Whether the keys inserting Markdown formatting are on, and whether holding a modifier shows the keys commands are on. */
const KEYS = Object.freeze(['power_user.enable_md_hotkeys', 'power_user.hotkey_overlay']);

/** The buttons a text editor's toolbar shows. */
const EDITOR_TOOLBAR = Object.freeze(['power_user.editor_toolbar']);

/** What the character list shows of each card: the field under its name, and its file name. */
const CHARACTER_LIST_ROWS = Object.freeze(['power_user.aux_field', 'power_user.show_card_avatar_urls']);

export const PAGE_SETTINGS = Object.freeze([...CHARACTER_LIST_ROWS, ...EDITOR_TOOLBAR, ...KEYS, ...AUTO_SELECT_INPUT, ...RELAXED_API_URLS, ...IMAGE_OVERSWIPE, ...CARD_STYLES, ...GROUP_CHAT_QUEUE, ...AUTO_SCROLL, ...GESTURES, ...CONFIRM_DELETE, ...AUTO_SAVE_EDITS, ...MESSAGE_SOUND, ...AUTO_SWIPE, ...AUTO_CONTINUE, ...MEDIA, ...EXTERNAL_MEDIA, ...STREAMING, ...SENDING]);
