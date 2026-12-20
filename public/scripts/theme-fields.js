export const THEME_FIELDS = Object.freeze([
    'main_text_color', 'italics_text_color', 'underline_text_color', 'quote_text_color', 'macro_colors',
    'blur_tint_color', 'chat_tint_color', 'user_mes_blur_tint_color', 'bot_mes_blur_tint_color', 'shadow_color',
    'shadow_width', 'border_color', 'font_scale', 'stacked_drawers', 'clip_behind_overlays',
    'avatar_style', 'chat_display', 'toastr_position', 'drawer_bar_position', 'drawer_bar_position_mobile',
    'chat_width', 'chat_width_max', 'custom_css', 'reduced_motion',
    'media_display', 'expand_message_actions',
]);

/** CSS variable each theme color setting sets, by setting name; its default comes from the setting. */
export const THEME_VARIABLES = Object.freeze({
    'theme/main_text_color': '--SmartThemeBodyColor',
    'theme/italics_text_color': '--SmartThemeEmColor',
    'theme/underline_text_color': '--SmartThemeUnderlineColor',
    'theme/quote_text_color': '--SmartThemeQuoteColor',
    'theme/blur_tint_color': '--SmartThemeBlurTintColor',
    'theme/chat_tint_color': '--SmartThemeChatTintColor',
    'theme/user_mes_blur_tint_color': '--SmartThemeUserMesBlurTintColor',
    'theme/bot_mes_blur_tint_color': '--SmartThemeBotMesBlurTintColor',
    'theme/shadow_color': '--SmartThemeShadowColor',
    'theme/border_color': '--SmartThemeBorderColor',
});
