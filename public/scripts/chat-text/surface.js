import { GFM, markdownParser, viewer } from '../../lib.js';
import { EMOJIS } from '../emojis.js';
import { handledInside } from '../interactive-content.js';
import { fadeIn } from './fade-in.js';
import { chatMarkdownExtensions } from './grammar.js';
import { codeHighlighting } from './highlight.js';
import { htmlInChatText } from './html-text.js';
import { chatLook } from './look.js';
import { macrosInCode } from './macro-text.js';
import { authorshipLookup } from '../text-authorship.js';
import { nameMacrosIn } from '../name-macros.js';

/**
 * @typedef {import('@pterror/interact-text/viewer').Overlay} Overlay
 * @typedef {import('@pterror/interact-text/viewer').Viewer} Reader
 * @typedef {import('@pterror/interact-text/rules').Widget} Piece
 * @typedef {import('@pterror/interact-markdown/rules').Html} Html
 * @typedef {import('./grammar.js').GrammarOptions} GrammarOptions
 */

/**
 * Rendering configuration for one kind of text.
 * @typedef {object} TextSetup
 * @property {string} key identifies everything except name macro values; a change recreates the reader
 * @property {string} [macrosKey] identifies the name macro values and their owner; a change re-renders only texts that
 *   contain a name macro
 * @property {Omit<GrammarOptions, 'emojis'>} grammar
 * @property {Html} html
 * @property {(source: string, from: number) => Piece} macro renders a macro on the viewer surface
 * @property {(source: string) => string | null | undefined} [macroValue] resolves macros inside HTML attributes; omitted
 *   leaves them as source
 * @property {import('../text-authorship.js').MacroAuthorship | null} [authorship] null when every macro resolves from
 *   scope values
 * @property {() => Overlay[]} [overlays] overlays for readers made by showText()
 * @property {() => TextSetup} [now] returns the setup for current settings; textSettingsChanged() re-renders with it.
 *   Omitted for setups that read no settings.
 * @property {string} [styles] style classes for both the reader element and an editor's content: `MESSAGE_TEXT` or
 *   `REASONING_TEXT`; omitted for unstyled text
 * @property {string} [scopeClass] class unique to the place the text is shown; `html` scopes `<style>` rules to it
 */

const TEXT_CLASS = 'chat-text';

/**
 * @param {TextSetup} drawn the current setup
 * @param {TextSetup} next
 * @param {string | null} text null when it can change while shown (editors)
 * @returns {boolean} whether switching to next needs no re-render
 */
function drawsSame(drawn, next, text) {
    return drawn.key === next.key && (drawn.macrosKey === next.macrosKey || (text !== null && nameMacrosIn(text).length === 0));
}

/** Class for chat's message text styles (markup constructs, not the message box). */
export const MESSAGE_TEXT = 'message-text';

/** Message text styles plus reasoning colors. */
export const REASONING_TEXT = `${MESSAGE_TEXT} reasoning-text`;

/**
 * @param {TextSetup} setup
 * @returns {string} classes for the element the text renders into
 */
export function textClasses(setup) {
    return [TEXT_CLASS, setup.styles, setup.scopeClass].filter(Boolean).join(' ');
}

/** @type {Map<string, import('@lezer/markdown').MarkdownParser>} */
const grammars = new Map();

/**
 * @param {Omit<GrammarOptions, 'emojis'>} options
 * @returns {import('@lezer/markdown').MarkdownParser}
 */
export function grammarOf(options) {
    const key = JSON.stringify([options.dialogueQuotes, options.encodeTags, options.escapeLines, options.reasoningMarkers]);
    let grammar = grammars.get(key);
    if (!grammar) {
        grammar = markdownParser.configure([
            GFM,
            macrosInCode,
            ...(options.encodeTags ? [] : [htmlInChatText]),
            ...chatMarkdownExtensions({ ...options, emojis: EMOJIS }),
        ]);
        grammars.set(key, grammar);
    }
    return grammar;
}

/**
 * @param {TextSetup} setup
 * @param {Overlay[]} overlays
 * @returns {Reader}
 */
function createReader(setup, overlays) {
    const made = viewer({
        grammar: grammarOf(setup.grammar),
        rules: lookOf(setup),
        overlays: [codeHighlighting, ...overlays],
        textClass: textClasses(setup),
    });
    readers.set(made.element, made);
    return made;
}

/**
 * Look for a setup; pass pill to use it in an editor.
 * @param {TextSetup} setup
 * @param {(source: string, from: number) => Piece | undefined} [pill] renders a macro in the editor
 * @param {() => import('../text-authorship.js').AuthorshipLookup | undefined} [authorship] defaults to the lookup for
 *   setup.authorship
 * @returns {import('@pterror/interact-text/rules').Rules}
 */
export function lookOf(setup, pill, authorship) {
    const own = authorshipLookup(setup.authorship ?? null);
    return chatLook({
        html: setup.html, emojis: EMOJIS, macro: setup.macro, pill, reasoningMarkers: setup.grammar.reasoningMarkers,
        macroValue: setup.macroValue, authorship: authorship ?? (() => own),
    });
}

/** @type {WeakMap<Node, Reader>} by reader element */
const readers = new WeakMap();

/**
 * Re-render callbacks keyed by reader element or editor content. textSettingsChanged() only reaches elements in the
 * document; detached texts re-render when shown again.
 * @type {WeakMap<Element, () => void>}
 */
const redraws = new WeakMap();

/** Call after settings that affect text rendering change; re-renders every TEXT_CLASS element in the document. */
export function textSettingsChanged() {
    for (const element of [...document.getElementsByClassName(TEXT_CLASS)]) redraws.get(element)?.();
}

/**
 * Registers an editor for textSettingsChanged().
 * @param {Element} content the editor's content element
 * @param {TextSetup} setup the current setup
 * @param {(setup: TextSetup) => void} drawWith applies a new setup
 */
export function redrawEditor(content, setup, drawWith) {
    let current = setup;
    redraws.set(content, () => {
        const next = current.now?.();
        if (!next || drawsSame(current, next, null)) return;
        current = next;
        drawWith(next);
    });
}

/**
 * @param {Node} node
 * @param {number} offset DOM offset within node
 * @returns {number | undefined} source position; undefined outside any reader
 */
export function sourcePositionAt(node, offset) {
    for (let at = /** @type {Node | null} */ (node); at; at = at.parentNode) {
        const reader = readers.get(at);
        if (reader) return reader.positionAt(node, offset);
    }
    return undefined;
}

/**
 * @param {MouseEvent} event
 * @returns {{ node: Node, offset: number } | null} DOM position under the pointer
 */
function caretAt(event) {
    // @ts-ignore Firefox
    if (document.caretPositionFromPoint) {
        // @ts-ignore
        const position = document.caretPositionFromPoint(event.clientX, event.clientY);
        return position ? { node: position.offsetNode, offset: position.offset } : null;
    }
    if (document.caretRangeFromPoint) {
        const range = document.caretRangeFromPoint(event.clientX, event.clientY);
        return range ? { node: range.startContainer, offset: range.startOffset } : null;
    }
    return null;
}

/**
 * Source position at which a click or double-click on rendered text should open the editor.
 * @param {MouseEvent} event
 * @param {HTMLElement} rendered the reader element
 * @returns {number | null} null if the event was defaultPrevented (handlers must run first), hit interactive content,
 *   or is a single click with text selected; 0 if the pointer is outside the text
 */
export function editPosition(event, rendered) {
    if (event.defaultPrevented) return null;
    if (event.type === 'click' && window.getSelection()?.toString()) return null;
    if (handledInside(event.target, rendered)) return null;
    const caret = caretAt(event);
    if (!caret || !rendered.contains(caret.node)) return 0;
    return sourcePositionAt(caret.node, caret.offset) ?? 0;
}

/**
 * The DOM selection in rendered as source positions, used as the initial editor selection.
 * @param {Element} rendered the reader element
 * @returns {{ from: number, to: number } | undefined} undefined unless both ends are inside rendered
 */
export function readerSelection(rendered) {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || !selection.anchorNode || !selection.focusNode) return undefined;
    if (!rendered.contains(selection.anchorNode) || !rendered.contains(selection.focusNode)) return undefined;
    const anchor = sourcePositionAt(selection.anchorNode, selection.anchorOffset);
    const focus = sourcePositionAt(selection.focusNode, selection.focusOffset);
    if (anchor === undefined || focus === undefined) return undefined;
    return { from: Math.min(anchor, focus), to: Math.max(anchor, focus) };
}

/**
 * @typedef {object} ContainerSurface
 * @property {TextSetup} setup the setup reader was created with
 * @property {Reader} reader
 * @property {ReturnType<typeof fadeIn>} fade
 * @property {string} text
 * @property {boolean} keepsView
 * @property {ViewTop | null} view line pinned at the scroller's top edge since the last render; cleared on user scroll
 */

/**
 * @typedef {object} ViewTop
 * @property {Element} scroller
 * @property {number} at source position of the line
 * @property {number} top viewport y of the line, in px
 */

/** @type {WeakMap<Element, ContainerSurface>} */
const readersByContainer = new WeakMap();

/** @type {WeakMap<Element, ContainerSurface>} surfaces with a pinned view, by reader element */
const holdingByElement = new WeakMap();

/** @type {WeakMap<Element, Set<ContainerSurface>>} surfaces with a pinned view, by scroller */
const holdingIn = new WeakMap();

/** User input events that release a pinned view. */
const SCROLL_INPUT = ['wheel', 'touchstart', 'keydown', 'pointerdown'];

/** @type {ResizeObserver | null} created lazily by hold() */
let heldSizes = null;

/**
 * Scrolls so the pinned line returns to its recorded viewport position.
 * @param {ContainerSurface} surface
 */
function keepHeld(surface) {
    const view = surface.view;
    if (!view) return;
    if (!surface.reader.element.isConnected) {
        release(surface);
        return;
    }
    const top = topOfPosition(surface.reader, view.at);
    if (top !== undefined && top !== view.top) view.scroller.scrollTop += top - view.top;
}

/**
 * @param {ContainerSurface} surface
 * @param {ViewTop} view
 */
function hold(surface, view) {
    release(surface);
    surface.view = view;
    holdingByElement.set(surface.reader.element, surface);
    heldSizes ??= new ResizeObserver((entries) => {
        for (const entry of entries) {
            const held = holdingByElement.get(entry.target);
            if (held) keepHeld(held);
        }
    });
    heldSizes.observe(surface.reader.element);
    let holding = holdingIn.get(view.scroller);
    if (!holding) {
        const set = holding = new Set();
        holdingIn.set(view.scroller, set);
        const scrolled = () => { for (const each of [...set]) release(each); };
        for (const type of SCROLL_INPUT) view.scroller.addEventListener(type, scrolled, { capture: true, passive: true });
    }
    holding.add(surface);
    keepHeld(surface);
}

/** @param {ContainerSurface} surface */
function release(surface) {
    if (!surface.view) return;
    holdingIn.get(surface.view.scroller)?.delete(surface);
    surface.view = null;
    holdingByElement.delete(surface.reader.element);
    heldSizes?.unobserve(surface.reader.element);
}

/**
 * @param {Element} element
 * @returns {Element | null} the nearest ancestor that scrolls its content vertically
 */
function scrollerOf(element) {
    for (let at = element.parentElement; at; at = at.parentElement) {
        if (at.scrollHeight > at.clientHeight && /^(auto|scroll|overlay)$/.test(getComputedStyle(at).overflowY)) return at;
    }
    return null;
}

/**
 * @param {Text} node
 * @param {number} offset
 * @returns {number | undefined} viewport top of the line containing offset
 */
function lineTop(node, offset) {
    const range = document.createRange();
    range.setStart(node, offset);
    range.setEnd(node, Math.min(offset + 1, node.length));
    return range.getClientRects()[0]?.top;
}

/**
 * @param {Reader} reader
 * @returns {Generator<{ node: Text, from: number }>} rendered text nodes with their source start positions
 */
function* drawnText(reader) {
    const walker = document.createTreeWalker(reader.element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const from = reader.positionAt(node, 0);
        if (from !== undefined) yield { node: /** @type {Text} */ (node), from };
    }
}

/**
 * @param {Element} container
 * @param {Reader} reader
 * @returns {ViewTop | null} the first line at or below the scroller's top edge; null if the edge doesn't cross container
 */
function textAtViewTop(container, reader) {
    const scroller = scrollerOf(container);
    if (!scroller) return null;
    const edge = scroller.getBoundingClientRect().top + scroller.clientTop;
    const box = container.getBoundingClientRect();
    if (box.top >= edge || box.bottom <= edge) return null;
    for (const { node, from } of drawnText(reader)) {
        const rects = [...node.parentElement?.getClientRects() ?? []];
        if (!rects.some(rect => rect.bottom > edge)) continue;
        for (let offset = 0; offset < node.length; offset++) {
            const top = lineTop(node, offset);
            if (top !== undefined && top >= edge) return { scroller, at: from + offset, top };
        }
    }
    return null;
}

/**
 * @param {Reader} reader
 * @param {number} at source position
 * @returns {number | undefined} viewport top of the line rendering at
 */
function topOfPosition(reader, at) {
    for (const { node, from } of drawnText(reader)) {
        if (at >= from && at < from + node.length) return lineTop(node, at - from);
        if (from > at) return lineTop(node, 0);
    }
    return undefined;
}

/**
 * @param {string} was
 * @param {string} now
 * @param {number} at position in `was`
 * @returns {number} the corresponding position in `now`, or the start of the changed region if at was inside it
 */
function mapPosition(was, now, at) {
    let start = 0;
    while (start < was.length && start < now.length && was[start] === now[start]) start++;
    let end = 0;
    while (end < was.length - start && end < now.length - start && was[was.length - 1 - end] === now[now.length - 1 - end]) end++;
    if (at < start) return at;
    if (at >= was.length - end) return at + now.length - was.length;
    return start;
}

/**
 * Renders text into container, reusing its reader so only changes are redrawn. The reader is recreated when drawsSame()
 * is false.
 * @param {Element} container
 * @param {string} text
 * @param {TextSetup} setup
 * @param {{ fade?: boolean, keepView?: boolean }} [options] fade: streamed reply; appended text fades in.
 *   keepView: on re-render, keep the line at the scroller's top edge fixed on screen, including through later resizes
 *   (e.g. images loading), until the user scrolls. Sticky per container once set.
 * @returns {Reader}
 */
export function showText(container, text, setup, { fade = false, keepView } = {}) {
    let containerSurface = readersByContainer.get(container);
    const keepsView = keepView ?? containerSurface?.keepsView ?? false;
    const was = containerSurface && keepsView
        ? { text: containerSurface.text, view: containerSurface.view ?? textAtViewTop(container, containerSurface.reader) }
        : null;
    if (!containerSurface || !drawsSame(containerSurface.setup, setup, text)) {
        if (containerSurface) release(containerSurface);
        containerSurface?.reader.stop();
        // Reuse the fader so already-shown text doesn't fade in again.
        const fader = containerSurface?.fade ?? fadeIn();
        /** @type {ContainerSurface} */
        const made = { setup, reader: createReader(setup, [fader, ...(setup.overlays?.() ?? [])]), fade: fader, text: containerSurface?.text ?? '', keepsView, view: null };
        redraws.set(made.reader.element, () => {
            const next = setup.now?.();
            if (next && !drawsSame(made.setup, next, made.text) && readersByContainer.get(container) === made) showText(container, made.text, next);
        });
        containerSurface = made;
        readersByContainer.set(container, containerSurface);
    }
    containerSurface.keepsView = keepsView;
    if (fade) {
        let start = 0;
        while (start < containerSurface.text.length && start < text.length && containerSurface.text[start] === text[start]) start++;
        containerSurface.fade.added(start, text.length);
    }
    containerSurface.text = text;
    containerSurface.reader.setText(text);
    if (container.firstChild !== containerSurface.reader.element || container.childNodes.length !== 1) {
        container.replaceChildren(containerSurface.reader.element);
    }
    if (was?.view) hold(containerSurface, { ...was.view, at: mapPosition(was.text, text, was.view.at) });
    return containerSurface.reader;
}

/**
 * Stops and forgets container's reader; call before the container shows something else.
 * @param {Element} container
 */
export function stopText(container) {
    const surface = readersByContainer.get(container);
    if (surface) release(surface);
    surface?.reader.stop();
    readersByContainer.delete(container);
}

/**
 * @param {string} source
 * @returns {Piece} the macro rendered as source text
 */
function literalMacro(source) {
    return {
        toDOM() {
            const made = document.createElement('span');
            made.textContent = source;
            return made;
        },
        eq: () => false,
    };
}

/** @type {TextSetup} markdown without HTML; macros left as source */
export const PLAIN_TEXT = { key: 'plain', grammar: { encodeTags: true }, html: () => undefined, macro: literalMacro };

/**
 * A standalone reader. On textSettingsChanged() it may replace its element in the DOM, so read `element` each time.
 * @param {TextSetup} setup
 * @param {HTMLElement|null} [host] Widget mount point owned by the caller.
 * @returns {Reader}
 */
export function textReader(setup, host = null) {
    let current = setup;
    let made = createReader(setup, setup.overlays?.() ?? []);
    if (host) host.append(made.element);
    /** @type {string | null} */
    let text = null;
    const redraw = () => {
        const next = current.now?.();
        if (!next || drawsSame(current, next, text)) return;
        const was = made;
        current = next;
        made = createReader(next, next.overlays?.() ?? []);
        redraws.set(made.element, redraw);
        if (text !== null) made.setText(text);
        was.element.replaceWith(made.element);
        was.stop();
    };
    redraws.set(made.element, redraw);
    return {
        get element() {
            return made.element;
        },
        setText(nextText) {
            text = nextText;
            made.setText(nextText);
        },
        positionAt: (node, offset) => made.positionAt(node, offset),
        stop: () => made.stop(),
    };
}

/**
 * Renders text once; the result does not respond to textSettingsChanged().
 * @param {string} text
 * @param {TextSetup} setup
 * @returns {HTMLElement}
 */
export function renderedText(text, setup) {
    const surfaceReader = createReader(setup, setup.overlays?.() ?? []);
    surfaceReader.setText(text);
    return surfaceReader.element;
}
