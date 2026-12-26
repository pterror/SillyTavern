import { parse, stringify } from '@adobe/css-tools';
import type { Html } from '@pterror/interact-markdown/rules';
import DOMPurify from 'dompurify';

export type Loading = {
    /** Whether what another site holds loads. `address`: this one, as an element's attribute has it. */
    readonly loads: (address?: string) => boolean;
    /** Whether videos and sounds may start by themselves. */
    readonly plays: () => boolean;
    /** Put before every selector of a `<style>`; '' for none. */
    readonly styleScope: string;
    /**
     * The attributes of a button drawn in place of a picture, video or sound that may not load; null to leave it out
     * instead.
     */
    readonly asks: ((addresses: readonly string[]) => Record<string, string>) | null;
};

/** An attribute for the button of `asks`, which a text can't write. */
export const OUTSIDE = 'data-outside';
const ASKED_FOR = new Set(['img', 'video', 'audio']);

const HTML_ELEMENTS =
    'a abbr acronym address area article aside audio b bdi bdo big blink blockquote br button canvas caption center cite ' +
    'code col colgroup data datalist dd del details dfn dir div dl dt em fieldset figcaption figure font footer h1 h2 h3 ' +
    'h4 h5 h6 header hgroup hr i img input ins kbd label legend li main map mark marquee menu meter nav nobr ol optgroup ' +
    'option output p picture pre progress q rp rt ruby s samp section select small source span strike strong style sub ' +
    'summary sup table tbody td textarea tfoot th thead time tr track tt u ul var video wbr';
const SVG_ELEMENTS =
    'svg animate animatecolor animatemotion animatetransform circle clippath defs desc ellipse feblend fecolormatrix ' +
    'fecomponenttransfer fecomposite feconvolvematrix fediffuselighting fedisplacementmap fedistantlight fedropshadow ' +
    'feflood fefunca fefuncb fefuncg fefuncr fegaussianblur feimage femerge femergenode femorphology feoffset ' +
    'fepointlight fespecularlighting fespotlight fetile feturbulence filter g image line lineargradient marker mask ' +
    'metadata mpath path pattern polygon polyline radialgradient rect set stop switch symbol text textpath title tspan view';
const ELEMENTS = new Set(`${HTML_ELEMENTS} ${SVG_ELEMENTS}`.split(' '));

const MEDIA = new Set(['audio', 'video', 'source', 'track', 'img', 'picture', 'input', 'image', 'feimage']);
const MEDIA_URLS = new Set(['src', 'srcset', 'poster', 'href', 'xlink:href']);
const OPENS_PAGES = new Set(['a', 'area']);
const ALLOWED_CLASS = /^(?:fa-|note-)|^monospace$/;

/** Whether `url` is absolute and of another site. */
function isOutside(url: string): boolean {
    const at = url.trim();
    return (at.indexOf('://') > 0 || at.startsWith('//')) && !at.startsWith(document.location.origin);
}

/** Whether a media attribute, including any `srcset` candidate, loads from another site. */
const loadsOutside = (attribute: string, value: string): boolean =>
    attribute === 'srcset'
        ? value.split(',').some((candidate) => isOutside(candidate.trim().split(/\s+/)[0] ?? ''))
        : isOutside(value);

/** Classes prefixed with `custom-`, so a text's styles can't target the app's classes. */
const prefixedClasses = (value: string): string =>
    value
        .split(/\s+/)
        .filter((name) => name !== '')
        .map((name) => (ALLOWED_CLASS.test(name) || name.startsWith('custom-') ? name : `custom-${name}`))
        .join(' ');

const prefixedSelector = (selector: string): string =>
    selector.replace(/\.(-?[_a-zA-Z][\w-]*)/g, (match, name: string) =>
        name.startsWith('custom-') ? match : `.custom-${name}`,
    );

/** What rules of every kind have, of css-tools' types for each. */
type StyleRule = {
    type: string;
    selectors?: string[];
    declarations?: { value?: string }[];
    rules?: StyleRule[];
};

/**
 * The sheet for `styleScope` only, without `@import`, and without declarations naming another site unless those load.
 * Undefined if it doesn't parse.
 */
function scopedStyle(css: string, { loads, styleScope }: Loading): string | undefined {
    const scope = (rule: StyleRule) => {
        if (rule.selectors !== undefined)
            rule.selectors = rule.selectors.map((selector) => `${styleScope}${prefixedSelector(selector)}`);
        if (rule.declarations?.some(({ value }) => value?.includes('://') === true) === true && !loads())
            rule.declarations = rule.declarations.filter(({ value }) => value?.includes('://') !== true);
        if (rule.rules !== undefined) {
            rule.rules = rule.rules.filter((inner) => inner.type !== 'import');
            rule.rules.forEach(scope);
        }
    };
    try {
        const sheet = parse(css);
        scope(sheet.stylesheet as unknown as StyleRule);
        return stringify(sheet);
    } catch {
        return undefined;
    }
}

/**
 * The HTML a text may have: `ELEMENTS`, attributes DOMPurify accepts, classes prefixed, `<style>` scoped, links in a new
 * tab, and what other sites hold only where it loads. The rest is drawn as its source.
 */
export function htmlPolicy(now: () => Loading): Html {
    return (name, attributes, content) => {
        if (!ELEMENTS.has(name)) return undefined;
        const loading = now();
        if (name === 'style') {
            const style = scopedStyle(content ?? '', loading);
            return style === undefined ? undefined : { name, attributes: {}, content: style };
        }
        const refused = MEDIA.has(name)
            ? Object.entries(attributes).filter(
                  ([attribute, value]) =>
                      MEDIA_URLS.has(attribute) &&
                      loadsOutside(attribute, value) &&
                      DOMPurify.isValidAttribute(name, attribute, value) &&
                      !loading.loads(value),
              )
            : [];
        if (refused.length > 0)
            return loading.asks !== null && ASKED_FOR.has(name)
                ? {
                      name: 'button',
                      attributes: { type: 'button', ...loading.asks(refused.map(([, value]) => value)) },
                  }
                : { name, attributes: { hidden: '' } };
        const kept: Record<string, string> = {};
        for (const [attribute, value] of Object.entries(attributes)) {
            if (attribute === 'markdown' || attribute === OUTSIDE) continue;
            if (attribute === 'autoplay' && !loading.plays()) continue;
            if (!DOMPurify.isValidAttribute(name, attribute, value)) continue;
            kept[attribute] = attribute === 'class' ? prefixedClasses(value) : value;
        }
        if (OPENS_PAGES.has(name)) {
            kept['target'] = '_blank';
            kept['rel'] = 'noopener';
        }
        return { name, attributes: kept, ...(content === undefined ? {} : { content }) };
    };
}
