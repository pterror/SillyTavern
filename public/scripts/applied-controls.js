import { newUi, onceStarted } from './new-ui-page.js';
import { channelsOf, sameColor } from './css-color.js';
import { t } from './i18n.js';

// The User Settings drawer's controls of settings that the new page puts into effect: each shows its setting as the
// level slider's range gives it and writes at the top of that range.

/** @typedef {import('/ui/entry.js').NewUi['settings']} Settings */

/**
 * @typedef {object} Control
 * @property {string} [event] of the control that says the user changed it; 'input' unless given
 * @property {(event: Event) => unknown} read the value chosen; undefined for none
 * @property {(value: any) => void} show
 */

const input = (/** @type {string} */ id) => /** @type {HTMLInputElement} */ (document.getElementById(id));

/** @type {(id: string, inverted?: boolean) => Control} */
const checkbox = (id, inverted = false) => ({
    read: () => input(id).checked !== inverted,
    show: value => { input(id).checked = value !== inverted; },
});

/** @type {(id: string, event?: string) => Control} */
const text = (id, event = 'input') => ({
    event,
    read: () => input(id).value,
    show: value => { input(id).value = value; },
});

/** @type {(id: string, counter?: string) => Control} `counter`: the number beside a slider */
const number = (id, counter) => ({
    read: ({ target }) => {
        const { value } = /** @type {HTMLInputElement} */ (target);
        return value === '' || Number.isNaN(Number(value)) ? undefined : Number(value);
    },
    show: value => { for (const each of [id, counter]) if (each) input(each).value = String(value); },
});

/**
 * A CSS color as the picker writes it. The picker takes forms it doesn't read for other colors, and says so in a `change`.
 * @param {string} value
 */
function asPicked(value) {
    const [r, g, b, a] = channelsOf(value) ?? drawn(value);
    const channel = (/** @type {number} */ amount) => Math.round(Math.min(255, Math.max(0, amount)));
    return `rgba(${channel(r)}, ${channel(g)}, ${channel(b)}, ${Math.round(Math.min(1, Math.max(0, a)) * 100) / 100})`;
}

/**
 * The channels of a color in any form the browser knows; black for what is no color.
 * @param {string} value
 * @returns {[number, number, number, number]}
 */
function drawn(value) {
    const pen = /** @type {OffscreenCanvasRenderingContext2D} */ (new OffscreenCanvas(1, 1).getContext('2d'));
    pen.fillStyle = value;
    pen.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
}

/** @type {(id: string) => Control} */
const color = id => ({
    event: 'change',
    // The picker says `change` on load too, with the color it was given written as rgba().
    read: (event) => {
        const { rgba } = /** @type {CustomEvent} */ (event).detail;
        return sameColor(rgba, input(id).getAttribute('color') ?? '') ? undefined : rgba;
    },
    show: value => input(id).setAttribute('color', asPicked(value)),
});

/** @type {Record<string, [ids: string[], control: Control]>} by key, of APPLIED_KEYS */
const CONTROLS = {
    main_text_color: [['main-text-color-picker'], color('main-text-color-picker')],
    italics_text_color: [['italics-color-picker'], color('italics-color-picker')],
    underline_text_color: [['underline-color-picker'], color('underline-color-picker')],
    quote_text_color: [['quote-color-picker'], color('quote-color-picker')],
    blur_tint_color: [['blur-tint-color-picker'], color('blur-tint-color-picker')],
    chat_tint_color: [['chat-tint-color-picker'], color('chat-tint-color-picker')],
    user_mes_blur_tint_color: [['user-mes-blur-tint-color-picker'], color('user-mes-blur-tint-color-picker')],
    bot_mes_blur_tint_color: [['bot-mes-blur-tint-color-picker'], color('bot-mes-blur-tint-color-picker')],
    shadow_color: [['shadow-color-picker'], color('shadow-color-picker')],
    border_color: [['border-color-picker'], color('border-color-picker')],
    font_scale: [['font_scale', 'font_scale_counter'], number('font_scale', 'font_scale_counter')],
    shadow_width: [['shadow_width', 'shadow_width_counter'], number('shadow_width', 'shadow_width_counter')],
    chat_width_max: [['chat_width_max'], number('chat_width_max')],
    avatar_style: [['avatar_style'], text('avatar_style', 'change')],
    chat_display: [['chat_display'], text('chat_display', 'change')],
    toastr_position: [['toastr_position'], text('toastr_position', 'change')],
    drawer_bar_position: [['drawer_bar_position'], text('drawer_bar_position', 'change')],
    drawer_bar_position_mobile: [['drawer_bar_position_mobile'], text('drawer_bar_position_mobile', 'change')],
    media_display: [['media_display'], text('media_display', 'change')],
    custom_css: [['customCSS'], text('customCSS')],
    clip_behind_overlays: [['clipBehindOverlays'], checkbox('clipBehindOverlays')],
    reduced_motion: [['reduced_motion'], checkbox('reduced_motion')],
    expand_message_actions: [['expandMessageActions'], checkbox('expandMessageActions')],
    tab_icons_only: [['tab_icons_only'], checkbox('tab_icons_only')],
    forbid_external_media: [['allow_external_media'], checkbox('allow_external_media', true)],
    media_autoplay: [['media_autoplay'], checkbox('media_autoplay')],
    media_volume: [['media_volume', 'media_volume_counter'], number('media_volume', 'media_volume_counter')],
    stream_fade_in: [['stream_fade_in'], checkbox('stream_fade_in')],
};

/**
 * Writes a setting's values one at a time, passing over those a newer one replaced meanwhile.
 * @param {Settings} settings
 * @param {string} path
 */
function writerOf(settings, path) {
    /** @type {{ value: unknown } | null} */
    let next = null;
    let isWriting = false;
    return {
        isWriting: () => isWriting,
        /** @param {unknown} value */
        async write(value) {
            next = { value };
            if (isWriting) return;
            isWriting = true;
            while (next !== null) {
                const { value: sent } = /** @type {{ value: unknown }} */ (next);
                next = null;
                if (!await settings.setValue(path, sent)) toastr.error(t`The setting couldn't be saved.`);
            }
            isWriting = false;
        },
    };
}

/** @param {Settings} settings */
function bindControls(settings) {
    for (const [key, [ids, { event = 'input', read, show }]] of Object.entries(CONTROLS)) {
        const path = `power_user.${key}`;
        const { write, isWriting } = writerOf(settings, path);
        settings.mirror(path, value => { if (!isWriting()) show(value); });
        for (const id of ids) {
            input(id).addEventListener(event, async (change) => {
                const value = read(change);
                if (value === undefined) return;
                show(value);
                await write(value);
                const stored = settings.value(path);
                if (stored !== undefined && !isWriting()) show(stored);
            });
        }
    }
}

/**
 * A setting an old editor of its own holds, by key of `power_user`. `get`: what was set last, before it is stored too.
 * @param {string} key
 */
export function storedSetting(key) {
    const path = `power_user.${key}`;
    /** @type {ReturnType<typeof writerOf> | null} */
    let writer = null;
    /** @type {unknown} */
    let written;
    return {
        get: () => (writer?.isWriting() ? written : newUi().settings.value(path)),
        /** @param {unknown} value */
        set(value) {
            writer ??= writerOf(newUi().settings, path);
            written = value;
            return writer.write(value);
        },
    };
}

/** A system that asks for reduced motion has the last word. */
function showSystemMotion() {
    const system = window.matchMedia('(prefers-reduced-motion: reduce)');
    const show = () => {
        const control = input('reduced_motion');
        control.disabled = system.matches;
        const title = system.matches ? t`Controlled by your operating system's reduced motion setting` : t`Disable animations and transitions`;
        control.closest('label')?.setAttribute('title', title);
    };
    system.addEventListener('change', show);
    show();
}

export function initAppliedControls() {
    showSystemMotion();
    onceStarted((page) => {
        bindControls(page.settings);
        return () => {};
    });
}
