import { DOMPurify, css } from '../../lib.js';

/**
 * @typedef {import('@pterror/interact-markdown/rules').HtmlElement} HtmlElement
 * @typedef {import('@pterror/interact-markdown/rules').Html} Html
 */

/**
 * @typedef {object} PolicyOptions
 * @property {(address?: string) => boolean} mediaAllowed whether cross-origin media may load; `address`: this one, as an
 *   attribute of an element has it
 * @property {() => boolean} autoplay whether the `autoplay` attribute is kept
 * @property {string} styleScope selector prefixed to every rule in a `<style>` element; '' for none
 * @property {() => void} [blocked] called when cross-origin media is hidden
 * @property {(addresses: string[]) => Record<string, string>} [asks] the attributes of a button drawn in place of a
 *   picture, video or sound that may not load
 */

/** An attribute for the button of `asks`, which chat text can't write. */
export const OUTSIDE = 'data-outside';
const ASKED_FOR = new Set(['img', 'video', 'audio']);

const ELEMENTS = new Set([
    'a', 'abbr', 'acronym', 'address', 'area', 'article', 'aside', 'audio', 'b', 'bdi', 'bdo', 'big', 'blink',
    'blockquote', 'br', 'button', 'canvas', 'caption', 'center', 'cite', 'code', 'col', 'colgroup', 'data', 'datalist',
    'dd', 'del', 'details', 'dfn', 'dir', 'div', 'dl', 'dt', 'em', 'fieldset', 'figcaption', 'figure', 'font', 'footer',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'i', 'img', 'input', 'ins', 'kbd', 'label', 'legend',
    'li', 'main', 'map', 'mark', 'marquee', 'menu', 'meter', 'nav', 'nobr', 'ol', 'optgroup', 'option', 'output', 'p',
    'picture', 'pre', 'progress', 'q', 'rp', 'rt', 'ruby', 's', 'samp', 'section', 'select', 'small', 'source', 'span',
    'strike', 'strong', 'style', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'textarea', 'tfoot', 'th', 'thead',
    'time', 'tr', 'track', 'tt', 'u', 'ul', 'var', 'video', 'wbr',
    'svg', 'animate', 'animatecolor', 'animatemotion', 'animatetransform', 'circle', 'clippath', 'defs', 'desc',
    'ellipse', 'feblend', 'fecolormatrix', 'fecomponenttransfer', 'fecomposite', 'feconvolvematrix',
    'fediffuselighting', 'fedisplacementmap', 'fedistantlight', 'fedropshadow', 'feflood', 'fefunca', 'fefuncb',
    'fefuncg', 'fefuncr', 'fegaussianblur', 'feimage', 'femerge', 'femergenode', 'femorphology', 'feoffset',
    'fepointlight', 'fespecularlighting', 'fespotlight', 'fetile', 'feturbulence', 'filter', 'g', 'image', 'line',
    'lineargradient', 'marker', 'mask', 'metadata', 'mpath', 'path', 'pattern', 'polygon', 'polyline',
    'radialgradient', 'rect', 'set', 'stop', 'switch', 'symbol', 'text', 'textpath', 'title', 'tspan', 'view',
]);

const MEDIA = new Set(['audio', 'video', 'source', 'track', 'img', 'picture', 'input', 'image', 'feimage']);
const MEDIA_URLS = ['src', 'srcset', 'poster', 'href', 'xlink:href'];
const OPENS_PAGES = new Set(['a', 'area']);
const ALLOWED_CLASS = /^(?:fa-|note-)|^monospace$/;

/**
 * @param {string} url
 * @returns {boolean} whether url is absolute and cross-origin
 */
function isExternal(url) {
    const at = url.trim();
    return (at.indexOf('://') > 0 || at.startsWith('//')) && !at.startsWith(globalThis.location?.origin ?? '\0');
}

/**
 * @param {string} name
 * @param {string} value
 * @returns {boolean} whether a media URL attribute (including any srcset candidate) is cross-origin
 */
function loadsExternal(name, value) {
    if (name === 'srcset') return value.split(',').some(candidate => isExternal(candidate.trim().split(/\s+/)[0] ?? ''));
    return isExternal(value);
}

/**
 * @param {string} value
 * @returns {string} classes prefixed with `custom-` (except ALLOWED_CLASS), so chat styles can't target page classes
 */
function prefixedClasses(value) {
    return value.split(/\s+/).filter(Boolean).map(name => (ALLOWED_CLASS.test(name) || name.startsWith('custom-') ? name : `custom-${name}`)).join(' ');
}

/**
 * @param {string} selector
 * @returns {string} selector with classes prefixed to match prefixedClasses()
 */
function prefixedSelector(selector) {
    return selector.replace(/\.(-?[_a-zA-Z][\w-]*)/g, (match, name) => (name.startsWith('custom-') ? match : `.custom-${name}`));
}

/**
 * @param {string} text
 * @param {PolicyOptions} options
 * @returns {string | undefined} the sheet with selectors scoped to styleScope, `@import`s dropped, and declarations
 *   containing `://` dropped unless mediaAllowed(); undefined if it fails to parse
 */
function scopedStyle(text, { mediaAllowed, styleScope }) {
    const allowMedia = mediaAllowed();
    /** @param {any} rule */
    const scope = (rule) => {
        if (Array.isArray(rule.selectors)) {
            rule.selectors = rule.selectors.map((/** @type {string} */ selector) => `${styleScope}${prefixedSelector(selector)}`);
        }
        if (!allowMedia && Array.isArray(rule.declarations)) {
            rule.declarations = rule.declarations.filter((/** @type {any} */ declaration) => !String(declaration.value ?? '').includes('://'));
        }
        if (Array.isArray(rule.rules)) {
            rule.rules = rule.rules.filter((/** @type {any} */ inner) => inner.type !== 'import');
            rule.rules.forEach(scope);
        }
    };
    try {
        const sheet = css.parse(text);
        scope(sheet.stylesheet);
        return css.stringify(sheet);
    } catch {
        return undefined;
    }
}

/**
 * HTML policy for chat text: ELEMENTS only, attributes DOMPurify accepts, classes prefixed, `<style>` scoped,
 * cross-origin media hidden unless mediaAllowed(), `autoplay` dropped unless autoplay(), links forced to a new tab.
 * Returning undefined renders the element as source text.
 * @param {PolicyOptions} options
 * @returns {Html}
 */
export function chatHtmlPolicy(options) {
    return (name, attributes, content) => {
        if (!ELEMENTS.has(name)) return undefined;
        if (name === 'style') {
            const style = scopedStyle(content ?? '', options);
            return style === undefined ? undefined : { name, attributes: {}, content: style };
        }
        const refused = MEDIA.has(name)
            ? Object.entries(attributes).filter(([attribute, value]) =>
                MEDIA_URLS.includes(attribute) && loadsExternal(attribute, value) && !options.mediaAllowed(value)
                && DOMPurify.isValidAttribute(name, attribute, value))
            : [];
        if (refused.length > 0) {
            options.blocked?.();
            return options.asks && ASKED_FOR.has(name)
                ? { name: 'button', attributes: { type: 'button', ...options.asks(refused.map(([, value]) => value)) } }
                : { name, attributes: { hidden: '' } };
        }
        /** @type {Record<string, string>} */
        const kept = {};
        for (const [attribute, value] of Object.entries(attributes)) {
            if (attribute === 'markdown' || attribute === OUTSIDE || (attribute === 'autoplay' && !options.autoplay())) continue;
            if (!DOMPurify.isValidAttribute(name, attribute, value)) continue;
            kept[attribute] = attribute === 'class' ? prefixedClasses(value) : value;
        }
        if (OPENS_PAGES.has(name)) {
            kept.target = '_blank';
            kept.rel = 'noopener';
        }
        return { name, attributes: kept, ...(content === undefined ? {} : { content }) };
    };
}
