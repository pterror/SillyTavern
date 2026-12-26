import { DOMPurify } from '../lib.js';
import { openExpandedText } from './text-box-editor.js';
import { initImageLightbox, onLightboxImageClick } from './image-lightbox.js';
import { getRequestHeaders } from './request-headers.js';
import { charactersStore } from './character-store.js';
import { alwaysAllowsCardStyles, externalMediaForbidden, mediaVolume } from './power-user.js';
import { viewState } from './view-state.js';
import {
    copyText,
    extractTextFromHTML,
    extractTextFromMarkdown,
    extractTextFromPDF,
    extractTextFromEpub,
    getBase64Async,
    getStringHash,
    humanFileSize,
    saveBase64AsFile,
    getFileExtension,
    convertTextToBase64,
} from './utils.js';
import { POPUP_TYPE, Popup, callGenericPopup } from './popup.js';
import { renderTemplateAsync } from './templates.js';
import { t } from './i18n.js';
import { accountStorage } from './util/AccountStorage.js';
import { MEDIA_SOURCE, MEDIA_TYPE } from './constants.js';

/**
 * @typedef {Object} FileAttachment
 * @property {string} url File URL
 * @property {number} size File size
 * @property {string} name File name
 * @property {number} created Timestamp
 * @property {string} [text] File text
 */

/**
 * @typedef {function} ConverterFunction
 * @param {File} file File object
 * @returns {Promise<string>} Converted file text
 */

const fileSizeLimit = 1024 * 1024 * 350; // 350 MB

/** @type {Record<string, ConverterFunction>} */
const converters = {
    'application/pdf': extractTextFromPDF,
    'text/html': extractTextFromHTML,
    'text/markdown': extractTextFromMarkdown,
    'application/epub+zip': extractTextFromEpub,
};

function findConverterKey(type) {
    return Object.keys(converters).find((key) => {
        if (type === key) {
            return true;
        }

        if (key.endsWith('*')) {
            return type.startsWith(key.substring(0, key.length - 1));
        }

        return false;
    });
}

function isConvertible(type) {
    return Boolean(findConverterKey(type));
}

function getConverter(type) {
    const key = findConverterKey(type);
    return key && converters[key];
}

/**
 * Stores a file to be attached to a message: a picture, video or sound as it is, anything else as its text.
 * @param {File} file
 * @param {string} [folder] of the user's images, for media
 * @returns {Promise<{ list: 'media', entry: MediaAttachment } | { list: 'files', entry: FileAttachment }>} what
 *   `extra[list]` gets; rejects with an Error for the user
 */
export async function storeAttachment(file, folder) {
    const name = `${Date.now()}_${getStringHash(file.name)}`;
    const base64 = async () => (await getBase64Async(file)).split(',')[1];
    const type = MEDIA_TYPE.getFromMime(file.type);
    if (type) {
        const url = await saveBase64AsFile(await base64(), folder, name, getFileExtension(file));
        return { list: 'media', entry: { url, type, title: file.name, source: MEDIA_SOURCE.UPLOAD } };
    }
    const convert = getConverter(file.type);
    const response = await fetch('/api/files/upload', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ name: `${name}.txt`, data: convert ? convertTextToBase64(await convert(file)) : await base64() }),
    });
    if (!response.ok) throw new Error(await response.text());
    const { path: url } = await response.json();
    return { list: 'files', entry: { url, size: file.size, name: file.name, created: Date.now() } };
}

/**
 * @param {File} file
 * @returns {Promise<string | null>} why it can't be attached
 */
export async function attachmentRefusal(file) {
    if (/^(image|video|audio)\//.test(file.type)) return null;
    if (file.size > fileSizeLimit) return t`File is too big. Maximum size is ${humanFileSize(fileSizeLimit)}.`;
    const isBinary = /^[\x00-\x08\x0E-\x1F\x7F-\xFF]*$/.test(await file.text());
    return isBinary && !isConvertible(file.type) ? t`Binary files are not supported. Select a text file or image.` : null;
}

class StylesPreference {
    /**
     * @param {string|null} id - The character's
     */
    constructor(id) {
        this.id = id;
    }

    /**
     * @returns {boolean} True if preference exists, false otherwise
     */
    exists() {
        if (!this.id) return true;
        const character = charactersStore.get(this.id);
        return character?.allow_global_styles != null;
    }

    /**
     * @returns {boolean} True if global styles are allowed, false otherwise
     */
    get() {
        if (!this.id) return false;
        const character = charactersStore.get(this.id);
        return !!character?.allow_global_styles;
    }

    /**
     * @param {boolean} allowed - Whether global styles are allowed
     */
    set(allowed) {
        if (!this.id) return;
        const character = charactersStore.get(this.id);
        if (character) {
            character.allow_global_styles = allowed;
        }
        fetch('/api/characters/allow-global-styles', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ character: this.id, allowed }),
        }).catch(err => console.error('Failed to save global styles preference:', err));
    }
}

async function migrateAllowGlobalStylesToDb() {
    if (localStorage.getItem('AllowGlobalStyles_migrated_to_db') === '1') return;

    const bulk = [];
    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith('AllowGlobalStyles-')) {
            const avatar = key.substring('AllowGlobalStyles-'.length);
            const allowed = localStorage.getItem(key) === 'true';
            if (avatar) bulk.push({ avatar, allowed });
        }
    }

    if (bulk.length > 0) {
        try {
            await fetch('/api/characters/allow-global-styles', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ bulk }),
            });
        } catch (err) {
            console.error('AllowGlobalStyles migration failed:', err);
            return;
        }
    }

    localStorage.setItem('AllowGlobalStyles_migrated_to_db', '1');
}


/**
 * Dialog to choose whether a card's styles apply globally or only to its creator's notes.
 * @param {string} id of a cached character
 */
export async function openGlobalStylesPreferenceDialog(id) {
    const preference = new StylesPreference(id);
    const currentValue = preference.exists() ? preference.get() : alwaysAllowsCardStyles();

    const template = $(await renderTemplateAsync('globalStylesPreference'));

    const allowedRadio = template.find('#global_styles_allowed');
    const forbiddenRadio = template.find('#global_styles_forbidden');

    allowedRadio.on('change', () => {
        preference.set(true);
        allowedRadio.prop('checked', true);
        forbiddenRadio.prop('checked', false);
    });

    forbiddenRadio.on('change', () => {
        preference.set(false);
        allowedRadio.prop('checked', false);
        forbiddenRadio.prop('checked', true);
    });

    const currentPreferenceRadio = currentValue ? allowedRadio : forbiddenRadio;
    template.find(currentPreferenceRadio).prop('checked', true);

    await callGenericPopup(template, POPUP_TYPE.TEXT, '', { wide: false, large: false });
}

const MEDIA_ALLOWED_FOR = 'external_media_allowed_overrides';
const MEDIA_FORBIDDEN_FOR = 'external_media_forbidden_overrides';

/**
 * @param {string} name
 * @returns {string[]} character avatars and group ids
 */
function entityList(name) {
    const list = viewState(name, []);
    return Array.isArray(list) ? list.map(String) : [];
}

/**
 * @param {string} id character avatar or group id
 * @returns {'allow' | 'forbid' | 'global'}
 */
function mediaPreferenceOf(id) {
    if (entityList(MEDIA_ALLOWED_FOR).includes(id)) return 'allow';
    if (entityList(MEDIA_FORBIDDEN_FOR).includes(id)) return 'forbid';
    return 'global';
}

/** @param {HTMLElement} element */
function addCopyToCodeBlocks(element) {
    for (const block of element.querySelectorAll('pre code')) {
        const copyButton = document.createElement('i');
        copyButton.classList.add('fa-solid', 'fa-copy', 'code-copy', 'interactable');
        copyButton.title = 'Copy code';
        copyButton.addEventListener('click', event => event.stopPropagation());
        copyButton.addEventListener('pointerup', async () => {
            await copyText(block.textContent);
            toastr.info(t`Copied!`, '', { timeOut: 2000 });
        });
        block.append(copyButton);
    }
}

/**
 * @param {string} url
 * @param {string} title
 * @param {boolean} isVideo
 * @returns {HTMLElement}
 */
function showMediaLightbox(url, title = '', isVideo = false) {
    let mediaElement;

    if (isVideo) {
        const video = document.createElement('video');
        video.src = url;
        video.classList.add('img_enlarged');
        video.controls = true;
        video.autoplay = true;
        mediaElement = video;
    } else {
        const img = document.createElement('img');
        img.src = url;
        img.classList.add('img_enlarged');
        mediaElement = img;
    }

    const mediaHolder = document.createElement('div');
    mediaHolder.classList.add('img_enlarged_holder');
    mediaHolder.append(mediaElement);
    const mediaContainer = document.createElement('div');
    mediaContainer.classList.add('img_enlarged_container');
    mediaContainer.append(mediaHolder);

    mediaElement.addEventListener('click', event => {
        const shouldZoom = !mediaElement.classList.contains('zoomed') && mediaElement.nodeName === 'IMG';
        mediaElement.classList.toggle('zoomed', shouldZoom);
        event.stopPropagation();
    });

    if (!isVideo) {
        const MIN_SCALE = 1;
        const MAX_SCALE = 5;
        const SCALE_STEP = 0.25;
        let scale = MIN_SCALE;

        const applyScale = newScale => {
            scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, newScale));
            mediaElement.style.transform = scale > MIN_SCALE ? `scale(${scale})` : '';
            mediaHolder.style.overflow = scale > MIN_SCALE ? 'auto' : '';
        };

        mediaHolder.addEventListener('wheel', event => {
            event.preventDefault();
            event.stopPropagation();
            applyScale(scale + (event.deltaY < 0 ? SCALE_STEP : -SCALE_STEP));
        }, { passive: false });

        const zoomControls = document.createElement('div');
        zoomControls.classList.add('img_enlarged_zoom_controls');

        const zoomIn = document.createElement('div');
        zoomIn.classList.add('right_menu_button', 'fa-solid', 'fa-magnifying-glass-plus');
        zoomIn.title = t`Zoom in`;

        const zoomOut = document.createElement('div');
        zoomOut.classList.add('right_menu_button', 'fa-solid', 'fa-magnifying-glass-minus');
        zoomOut.title = t`Zoom out`;

        const zoomReset = document.createElement('div');
        zoomReset.classList.add('right_menu_button', 'fa-solid', 'fa-magnifying-glass');
        zoomReset.title = t`Reset zoom`;

        for (const button of [zoomIn, zoomOut, zoomReset]) {
            button.addEventListener('click', event => event.stopPropagation());
        }
        zoomIn.addEventListener('click', () => applyScale(scale + SCALE_STEP));
        zoomOut.addEventListener('click', () => applyScale(scale - SCALE_STEP));
        zoomReset.addEventListener('click', () => applyScale(MIN_SCALE));

        zoomControls.append(zoomIn, zoomOut, zoomReset);
        mediaContainer.append(zoomControls);
    }

    if (title.trim().length > 0) {
        const mediaTitlePre = document.createElement('pre');
        const mediaTitleCode = document.createElement('code');
        mediaTitleCode.classList.add('img_enlarged_title', 'txt', 'hljs');
        mediaTitleCode.textContent = title;
        mediaTitlePre.append(mediaTitleCode);
        mediaTitleCode.addEventListener('click', event => {
            event.stopPropagation();
        });
        mediaContainer.append(mediaTitlePre);
        addCopyToCodeBlocks(mediaContainer);
    }

    const popup = new Popup(mediaContainer, POPUP_TYPE.DISPLAY, '', { large: true, transparent: true });

    popup.dlg.style.width = 'unset';
    popup.dlg.style.height = 'unset';
    popup.dlg.addEventListener('click', () => {
        popup.completeCancelled();
    });

    popup.show();
    return mediaElement;
}

export function initMessageMediaVolume() {
    const startAtUserVolume = (/** @type {Event} */ event) => {
        const media = event.target;
        if (!(media instanceof HTMLMediaElement) || media.dataset.userVolume !== undefined) return;
        if (!media.closest('.mes_text, .mes_reasoning, .field_preview, .cm-editor, .image_lightbox')) return;
        media.dataset.userVolume = '';
        media.volume = mediaVolume();
    };
    for (const type of ['loadstart', 'loadedmetadata', 'play']) document.addEventListener(type, startAtUserVolume, true);
}

export function addDOMPurifyHooks() {
    DOMPurify.addHook('afterSanitizeAttributes', function (node) {
        if ('target' in node) {
            node.setAttribute('target', '_blank');
            node.setAttribute('rel', 'noopener');
        }
    });
}

/**
 * @param {readonly string[]} avatars of the characters present; one who forbids media outweighs one who allows it
 */
export function isExternalMediaAllowedWith(avatars) {
    const preferences = avatars.map(mediaPreferenceOf);
    if (preferences.includes('forbid')) return false;
    return preferences.includes('allow') || !externalMediaForbidden();
}

/**
 * Shows a one-time toast that external media was blocked.
 */
export function warnExternalMediaBlocked() {
    const warningShownKey = 'mediaWarningShown:null';
    if (accountStorage.getItem(warningShownKey) !== null) return;
    const warningToast = toastr.warning(
        t`Use the 'Ext. Media' button to allow it. Click on this message to dismiss.`,
        t`External media has been blocked`,
        {
            timeOut: 0,
            preventDuplicates: true,
            onclick: () => toastr.clear(warningToast),
        },
    );
    accountStorage.setItem(warningShownKey, 'true');
}

export function initChatUtilities() {
    migrateAllowGlobalStylesToDb();

    $(document).on('click', '.editor_maximize', async function (e) {
        e.preventDefault();
        e.stopPropagation();

        const broId = $(this).attr('data-for');
        const bro = $(`#${broId}`);
        const withTab = $(this).attr('data-tab');

        if (!bro.length) {
            console.error('Could not find editor with id', broId);
            return;
        }

        openExpandedText(bro[0], {
            tab: Boolean(withTab), modal: Boolean(this.closest('dialog:modal')),
            focus: () => {
                if (bro[0].isConnected) bro[0].focus({ preventScroll: true });
                if (document.activeElement !== bro[0] && this.isConnected) this.focus({ preventScroll: true });
            },
        });
    });

    initImageLightbox(showMediaLightbox);
    $(document).on('click dblclick', '.field_preview img', onLightboxImageClick);
}
