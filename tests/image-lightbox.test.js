import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';

const window = new Window({ url: 'http://localhost:8000/' });
globalThis.Element = /** @type {any} */ (window.Element);

const { initImageLightbox, onLightboxImageClick } = await import('../public/scripts/image-lightbox.js');

/**
 * @param {string} html text containing an img
 * @param {'click' | 'dblclick'} [type]
 */
function clickImage(html, type = 'click') {
    /** @type {string[]} */
    const opened = [];
    initImageLightbox(url => opened.push(url));
    const text = window.document.createElement('div');
    text.innerHTML = html;
    const image = /** @type {any} */ (text.querySelector('img'));
    image.addEventListener(type, (/** @type {Event} */ event) => {
        onLightboxImageClick.call(image, /** @type {any} */ ({
            type,
            delegateTarget: text,
            isDefaultPrevented: () => event.defaultPrevented,
            preventDefault: () => event.preventDefault(),
            stopPropagation: () => {},
        }));
    });
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true });
    image.dispatchEvent(event);
    return { opened, prevented: event.defaultPrevented };
}

const IMAGE = '<img src="http://localhost:8000/x.png">';

test('click opens the lightbox', () => {
    expect(clickImage(IMAGE)).toEqual({ opened: ['http://localhost:8000/x.png'], prevented: true });
});

test('dblclick opens no second lightbox', () => {
    expect(clickImage(IMAGE, 'dblclick')).toEqual({ opened: [], prevented: true });
});

test('leaves a click on a linked image to the link', () => {
    expect(clickImage(`<a href="http://example.com/">${IMAGE}</a>`)).toEqual({ opened: [], prevented: false });
});
