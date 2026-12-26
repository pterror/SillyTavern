import { DOMPurify } from '../lib.js';
import { openExpandedText } from './text-box-editor.js';
import { initImageLightbox, onLightboxImageClick } from './image-lightbox.js';
import { copyText } from './utils.js';
import { POPUP_TYPE, Popup } from './popup.js';
import { t } from './i18n.js';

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

export function addDOMPurifyHooks() {
    DOMPurify.addHook('afterSanitizeAttributes', function (node) {
        if ('target' in node) {
            node.setAttribute('target', '_blank');
            node.setAttribute('rel', 'noopener');
        }
    });
}

export function initChatUtilities() {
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
