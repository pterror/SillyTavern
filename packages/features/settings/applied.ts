import type { Client } from '@st/page/client';
import { APPLIED_VIEW, SETTINGS } from './protocol.ts';
import type { AppliedView } from './protocol.ts';

/** The settings the page itself puts into effect, besides those that declare a `token`, with their values. */
export type AppliedSettings = {
    'theme/avatar_style': 'circle' | 'square' | 'rounded' | 'rectangle';
    'theme/chat_display': 'flat' | 'bubbles' | 'document';
    'theme/message_name_looks': boolean;
    'theme/chat_width_max': number;
    'theme/blur_tint_color': string;
    'theme/custom_css': string;
    'theme/macro_colors': unknown;
    'theme/reduced_motion': boolean;
    'theme/clip_behind_overlays': boolean;
    'theme/toastr_position': string;
    'theme/drawer_bar_position': 'top' | 'bottom' | 'left' | 'right';
    'theme/drawer_bar_position_mobile': 'top' | 'bottom';
    forbid_external_media: boolean;
    external_media_allowed_overrides: readonly string[];
    external_media_forbidden_overrides: readonly string[];
    media_autoplay: boolean;
    media_volume: number;
    stream_fade_in: boolean;
    send_on_enter: 'disabled' | 'auto' | 'enabled';
    confirm_message_delete: boolean;
    encode_tags: boolean;
    markdown_escape_strings: string;
    'reasoning/prefix': string;
    'reasoning/suffix': string;
    editor_toolbar: readonly string[];
    enable_md_hotkeys: boolean;
};

export type AppliedName = keyof AppliedSettings;

const NAMES: Readonly<Record<AppliedName, true>> = {
    'theme/avatar_style': true,
    'theme/chat_display': true,
    'theme/message_name_looks': true,
    'theme/chat_width_max': true,
    'theme/blur_tint_color': true,
    'theme/custom_css': true,
    'theme/macro_colors': true,
    'theme/reduced_motion': true,
    'theme/clip_behind_overlays': true,
    'theme/toastr_position': true,
    'theme/drawer_bar_position': true,
    'theme/drawer_bar_position_mobile': true,
    forbid_external_media: true,
    external_media_allowed_overrides: true,
    external_media_forbidden_overrides: true,
    media_autoplay: true,
    media_volume: true,
    stream_fade_in: true,
    send_on_enter: true,
    confirm_message_delete: true,
    encode_tags: true,
    markdown_escape_strings: true,
    'reasoning/prefix': true,
    'reasoning/suffix': true,
    editor_toolbar: true,
    enable_md_hotkeys: true,
};

/** Whether the page puts setting `name` into effect, so APPLIED_VIEW holds it. */
export const isApplied = (name: string): boolean => {
    const schema = SETTINGS[name];
    return Object.hasOwn(NAMES, name) || (schema !== undefined && 'token' in schema);
};

// Imported settings files hold values of any kind.
function fits(name: string, value: unknown): boolean {
    const { control, default: shipped } = SETTINGS[name]!;
    if (control?.kind === 'choice') return control.options.some((option) => option.value === value);
    return typeof value === typeof shipped && value !== null && Array.isArray(value) === Array.isArray(shipped);
}

/** The value of a setting; its default while it isn't read yet or where what is stored doesn't fit it. */
export type Applied = <Name extends AppliedName>(name: Name) => AppliedSettings[Name];

/**
 * APPLIED_VIEW of `client`'s tab. Where that isn't there (not read yet, or its tab was closed), the one of `home`, the
 * window's own client: the same cascade over the levels no tab adds to, such as the user's and the device's.
 */
export function appliedView(client: Client, home: Client): () => AppliedView | undefined {
    const [inTab, inWindow] = [client, home].map((each) => each.view<AppliedView>(APPLIED_VIEW)) as [
        () => AppliedView | undefined,
        () => AppliedView | undefined,
    ];
    return () => inTab() ?? inWindow();
}

/** The settings as they count in `client`'s tab, over all its levels (`appliedView`). Tracks each it is asked for. */
export function appliedSettings(client: Client, home: Client): Applied {
    const view = appliedView(client, home);
    return <Name extends AppliedName>(name: Name) => {
        const value = view()?.[name];
        return (fits(name, value) ? value : SETTINGS[name]!.default) as AppliedSettings[Name];
    };
}
