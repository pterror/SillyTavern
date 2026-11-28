// The settings the page reads by name, resolved for its tab, and states through the cascade (`/api/settings/state`)
// rather than holding them in the settings it saves whole. Each is named as the cascade names it, which for these is
// also its path in the saved settings. A settings area moves here with all its reads, writes and controls.

/** The sound a message plays when it arrives. */
const MESSAGE_SOUND = Object.freeze(['power_user.play_message_sound', 'power_user.play_sound_unfocused']);

export const PAGE_SETTINGS = Object.freeze([...MESSAGE_SOUND]);
