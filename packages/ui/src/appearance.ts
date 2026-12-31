import { createEffect, createRoot, createSignal, onCleanup, untrack } from 'solid-js';
import type { Client } from '@st/page/client';
import { cutBehind } from '@st/page/cut-behind';
import { NAME_STYLE_STILL_CLASS } from '@st/protocol/name-styles';
import { appliedSettings } from '@st/settings/applied';
import type { Applied } from '@st/settings/applied';
import { macroColorsCss, macroColorsOf } from '@st/settings/macro-colors';
import type { AppliedTokens } from '@st/settings/tokens';

/** How user text is shown where it is drawn. */
export type TextShowing = {
    /** Whether media from other sites loads with these avatars present; one who forbids it outweighs one who allows. */
    readonly mediaAllowed: (present: readonly string[]) => boolean;
    readonly autoplay: () => boolean;
    /** Whether what is added to a reply being written fades in. */
    readonly fadesIn: () => boolean;
};

/** Where text is, and not the app's own sounds. */
const TEXTS = '.page-tab, [data-kit], .field_preview, .cm-editor, .image_lightbox';
const WIDTH = '--st-chat-width';

/**
 * Puts the settings on how the app looks and plays into effect as they change: for the whole window as they count in
 * `client`'s tab, and in each page tab `dress` is told of as they count there.
 */
export function createAppearance({
    document,
    client,
    home,
    tokens,
    background,
    placeNotices,
}: {
    document: Document;
    client: Client;
    /** The window's own: whose settings count where a tab's aren't there. */
    home: Client;
    tokens: AppliedTokens;
    /** What shows through what is cut away behind overlays. */
    background: HTMLElement;
    placeNotices: (place: string) => void;
}) {
    const window = document.defaultView!;
    const { documentElement: root, body, head } = document;
    const inWindow = appliedSettings(client, home);
    const inTabs = new Map<Element, Applied>();

    const reduces = window.matchMedia('(prefers-reduced-motion: reduce)');
    const [systemReduces, setSystemReduces] = createSignal(reduces.matches);
    reduces.addEventListener('change', () => void setSystemReduces(reduces.matches));
    const isStill = () => systemReduces() || inWindow('theme/reduced_motion');

    const showingBy = (applied: Applied): TextShowing => ({
        mediaAllowed(present) {
            const among = (listed: readonly string[]) => present.some((avatar) => listed.includes(avatar));
            if (among(applied('external_media_forbidden_overrides'))) return false;
            return among(applied('external_media_allowed_overrides')) || !applied('forbid_external_media');
        },
        autoplay: () => applied('media_autoplay'),
        fadesIn: () => applied('stream_fade_in') && !isStill(),
    });

    const styleOf = (id: string, css: () => string) => {
        const style = document.createElement('style');
        style.id = id;
        head.append(style);
        createEffect(css, (text) => {
            // Written again, the same rules too, the browser styles every element of the document anew.
            if (style.textContent !== text) style.textContent = text;
        });
    };

    /** Media whose volume is as set here: once the user turns it, it is theirs. */
    const volumes = new WeakMap<HTMLMediaElement, number>();
    const volumeAt = (media: HTMLMediaElement) => {
        const tab = media.closest('.page-tab');
        const applied = (tab === null ? undefined : inTabs.get(tab)) ?? inWindow;
        return Math.min(100, Math.max(0, applied('media_volume'))) / 100;
    };
    const setVolume = (media: HTMLMediaElement) => {
        media.volume = untrack(() => volumeAt(media));
        // Read back: a browser may round it, or keep its own (iOS).
        volumes.set(media, media.volume);
    };
    const started = ({ target }: Event) => {
        if (target instanceof HTMLMediaElement && !volumes.has(target) && target.closest(TEXTS) !== null)
            setVolume(target);
    };
    for (const type of ['loadstart', 'loadedmetadata', 'play']) document.addEventListener(type, started, true);
    const volumeChanged = (within: ParentNode) => {
        for (const media of within.querySelectorAll<HTMLMediaElement>('audio, video'))
            if (volumes.get(media) === media.volume) setVolume(media);
    };

    createRoot(() => {
        createEffect(
            () => inWindow('theme/avatar_style'),
            (style) => {
                body.dataset['avatars'] = style;
            },
        );
        createEffect(() => inWindow('theme/toastr_position'), placeNotices);
        createEffect(isStill, (still) => {
            root.classList.toggle(NAME_STYLE_STILL_CLASS, still);
            if (still) root.style.setProperty('--animation-duration', '0ms');
            else root.style.removeProperty('--animation-duration');
        });
        createEffect(
            () => tokens.value('--SmartThemeBlurTintColor'),
            (color) => {
                if (color !== undefined) head.querySelector('meta[name=theme-color]')?.setAttribute('content', color);
            },
        );
        createEffect(
            () => inWindow('theme/clip_behind_overlays'),
            (cuts) => (cuts ? cutBehind(document, background) : undefined),
        );
        createEffect(
            () => inWindow('media_volume'),
            () => volumeChanged(document),
            { defer: true },
        );
        styleOf('macro-colors-style', () =>
            // The stored object changes in place: reading it whole tracks it.
            macroColorsCss(macroColorsOf(structuredCopy(inWindow('theme/macro_colors'))), (color) =>
                CSS.supports('color', color),
            ),
        );
        styleOf('custom-style', () => inWindow('theme/custom_css'));
    });

    return {
        /** Whether motion is reduced, by the user or the system. */
        isStill,
        inWindow,
        textsInWindow: showingBy(inWindow),
        /** How texts are shown in the tab of `client`. */
        textsIn: (client: Client) => showingBy(appliedSettings(client, home)),
        /** Gives the page tab `element` the look of its own settings, until its owner is disposed. */
        dress(element: HTMLElement, client: Client) {
            const applied = appliedSettings(client, home);
            inTabs.set(element, applied);
            onCleanup(() => inTabs.delete(element));
            createEffect(
                () => ({
                    avatars: applied('theme/avatar_style'),
                    messages: applied('theme/chat_display'),
                    nameLooks: applied('theme/message_name_looks') ? 'on' : 'off',
                }),
                (look) => {
                    Object.assign(element.dataset, look);
                },
            );
            createEffect(
                () => {
                    const width = applied('theme/chat_width_max');
                    return width === inWindow('theme/chat_width_max') ? null : width;
                },
                (width) => {
                    // Else the window's, whose changes are previewed.
                    if (width === null) element.style.removeProperty(WIDTH);
                    else element.style.setProperty(WIDTH, `${width}ch`);
                },
            );
            createEffect(
                () => applied('media_volume'),
                () => volumeChanged(element),
                { defer: true },
            );
        },
    };
}

const structuredCopy = (value: unknown): unknown => JSON.parse(JSON.stringify(value ?? null));

/** Changes when the texts drawn already are to be drawn again. */
export const drawingKey = (applied: Applied): string =>
    JSON.stringify([
        applied('forbid_external_media'),
        applied('external_media_allowed_overrides'),
        applied('external_media_forbidden_overrides'),
        applied('media_autoplay'),
    ]);
