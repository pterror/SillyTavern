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

export const PAGE_SETTINGS = Object.freeze([...MESSAGE_SOUND, ...AUTO_SWIPE, ...AUTO_CONTINUE, ...MEDIA, ...EXTERNAL_MEDIA]);
