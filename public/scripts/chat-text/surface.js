import { GFM, markdownParser, reader } from '../../lib.js';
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
 * @typedef {import('@pterror/interact-editor/reader').Overlay} Overlay
 * @typedef {import('@pterror/interact-editor/reader').Reader} Reader
 * @typedef {import('@pterror/interact-editor/look').Piece} Piece
 * @typedef {import('@pterror/interact-markdown/look').Html} Html
 * @typedef {import('./grammar.js').GrammarOptions} GrammarOptions
 */

/**
 * How a kind of text is drawn
 * @typedef {object} TextSetup
 * @property {string} key what tells this setup from another, but for its name macros' values; a container's reader is
 *   made again when it changes
 * @property {string} [macrosKey] what tells the values its name macros are drawn with, and whose they are, from others:
 *   a text with a name macro is drawn again when it changes
 * @property {Omit<GrammarOptions, 'emojis'>} grammar
 * @property {Html} html
 * @property {(source: string, from: number) => Piece} macro the piece the macro starting at `from` is drawn as in
 *   reading
 * @property {(source: string) => string | null | undefined} [macroValue] a macro's value from its scope, for a macro in
 *   an HTML attribute, which holds its value as text; none draws those as written
 * @property {import('../text-authorship.js').MacroAuthorship | null} [authorship] who wrote the text, as its macros are drawn:
 *   none when every macro is drawn from its scope's values
 * @property {() => Overlay[]} [overlays] the overlays of a reader made for a container
 * @property {() => TextSetup} [now] the setup as the settings it reads are now: what a text shown with this one is
 *   drawn with again when they change (`textSettingsChanged`); none for a setup that reads no settings
 * @property {string} [styles] the classes whose rules style the text, on the element it is read in and an editor's
 *   content alike: `MESSAGE_TEXT` or `REASONING_TEXT`; none for text drawn without chat's styles
 * @property {string} [scopeClass] a class of the element the text is drawn in, unique to the place it is shown, which
 *   `html` limits the text's style elements to; none for a text whose styles apply elsewhere
 */

const TEXT_CLASS = 'chat-text';

/**
 * @param {TextSetup} drawn the setup a text is drawn with
 * @param {TextSetup} next
 * @param {string | null} text the text; null where it can change while drawn, as an editor's
 * @returns {boolean} whether the text drawn with `next` is drawn as it is
 */
function drawsSame(drawn, next, text) {
    return drawn.key === next.key && (drawn.macrosKey === next.macrosKey || (text !== null && nameMacrosIn(text).length === 0));
}

/** The class of chat's styles for message text: how each construct a message draws looks, apart from its box */
export const MESSAGE_TEXT = 'message-text';

/** The classes of a reasoning's text: message text, in reasoning's colours */
export const REASONING_TEXT = `${MESSAGE_TEXT} reasoning-text`;

/**
 * @param {TextSetup} setup
 * @returns {string} the classes of the element a text of the setup is drawn in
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
    const made = reader({
        grammar: grammarOf(setup.grammar),
        look: lookOf(setup),
        overlays: [codeHighlighting, ...overlays],
        textClass: textClasses(setup),
    });
    readers.set(made.element, made);
    return made;
}

/**
 * How a kind of text is drawn, for reading and, with the pieces macros are drawn as there, for editing
 * @param {TextSetup} setup
 * @param {(source: string, from: number) => Piece | undefined} [pill] the piece the macro starting at `from` is drawn as in an editor
 * @param {() => import('../text-authorship.js').AuthorshipLookup | undefined} [authorship] who wrote the text drawn, in its positions; by
 *   default the setup's
 * @returns {import('@pterror/interact-editor/look').Look}
 */
export function lookOf(setup, pill, authorship) {
    const own = authorshipLookup(setup.authorship ?? null);
    return chatLook({
        html: setup.html, emojis: EMOJIS, macro: setup.macro, pill, reasoningMarkers: setup.grammar.reasoningMarkers,
        macroValue: setup.macroValue, authorship: authorship ?? (() => own),
    });
}

/** @type {WeakMap<Node, Reader>} each reader, by the element it draws into */
const readers = new WeakMap();

/**
 * How each text shown now draws itself again from its setup as it is now, by the element its text is in: a reader's
 * element, an editor's content. The page is what holds them: a text no longer in it is drawn again when shown again.
 * @type {WeakMap<Element, () => void>}
 */
const redraws = new WeakMap();

/**
 * Says the settings text is drawn by changed: every text shown in the page, read or edited, is drawn again with its
 * setup as it is now
 */
export function textSettingsChanged() {
    for (const element of [...document.getElementsByClassName(TEXT_CLASS)]) redraws.get(element)?.();
}

/**
 * Has an editor drawn again when the settings its text is drawn by change
 * @param {Element} content the editor's content, holding its text
 * @param {TextSetup} setup what it draws with now
 * @param {(setup: TextSetup) => void} drawWith draws it with another setup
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
 * The source position of a place in text a reader drew
 * @param {Node} node
 * @param {number} offset an offset in the node, as a DOM selection gives
 * @returns {number | undefined} the position in the text, or none outside any reader's text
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
 * @returns {{ node: Node, offset: number } | null} the place in the page under the pointer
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
 * Where in its source a click or double-click on read text starts an edit: the source position the reader drew there.
 * A click that something else handles starts none: one a handler marked with `preventDefault`, which it does before
 * this runs, or one on interactive content inside the text. Nor does a click when click to edit is off or text is
 * selected.
 * @param {MouseEvent} event
 * @param {HTMLElement} rendered the element the text is read in
 * @param {boolean} [clickToEdit]
 * @returns {number | null}
 */
export function editPosition(event, rendered, clickToEdit = false) {
    if (event.defaultPrevented) return null;
    if (event.type === 'click' && (!clickToEdit || window.getSelection()?.toString())) return null;
    if (handledInside(event.target, rendered)) return null;
    const caret = caretAt(event);
    if (!caret || !rendered.contains(caret.node)) return 0;
    return sourcePositionAt(caret.node, caret.offset) ?? 0;
}

/**
 * Where the reader's selection in a text is, as source positions: what an edit opened from it starts selected
 * @param {Element} rendered the element the text is read in
 * @returns {{ from: number, to: number } | undefined} the range, none when nothing in the text is selected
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
 * @property {TextSetup} setup what its reader was made with
 * @property {Reader} reader
 * @property {ReturnType<typeof fadeIn>} fade
 * @property {string} text
 * @property {boolean} keepsView
 * @property {ViewTop | null} view the line held at the view's top edge since the text was last drawn again, until the
 *   person scrolls
 */

/**
 * @typedef {object} ViewTop
 * @property {Element} scroller
 * @property {number} at the line's source position
 * @property {number} top where the line is on screen
 */

/** @type {WeakMap<Element, ContainerSurface>} */
const readersByContainer = new WeakMap();

/** @type {WeakMap<Element, ContainerSurface>} each surface holding its view, by its reader's element */
const holdingByElement = new WeakMap();

/** @type {WeakMap<Element, Set<ContainerSurface>>} the surfaces holding their view in each scroller */
const holdingIn = new WeakMap();

/** What the person does to scroll; a view is held only until they do */
const SCROLL_INPUT = ['wheel', 'touchstart', 'keydown', 'pointerdown'];

/** @type {ResizeObserver | null} made when a view is first held */
let heldSizes = null;

/**
 * Puts the held line back where it was on screen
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
 * @returns {number | undefined} the top of the line the place in the text node is on, in the viewport
 */
function lineTop(node, offset) {
    const range = document.createRange();
    range.setStart(node, offset);
    range.setEnd(node, Math.min(offset + 1, node.length));
    return range.getClientRects()[0]?.top;
}

/**
 * @param {Reader} reader
 * @returns {Generator<{ node: Text, from: number }>} the text nodes the reader drew, with where each starts in its text
 */
function* drawnText(reader) {
    const walker = document.createTreeWalker(reader.element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const from = reader.positionAt(node, 0);
        if (from !== undefined) yield { node: /** @type {Text} */ (node), from };
    }
}

/**
 * What of a container's text is at the top edge of the scroll container it is read in: the source position of the
 * first line there and where that line is on screen. None when the edge doesn't cross the text.
 * @param {Element} container
 * @param {Reader} reader
 * @returns {ViewTop | null}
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
 * @param {number} at a source position
 * @returns {number | undefined} the top of the line the reader drew the position on, in the viewport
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
 * @param {number} at a position in `was`
 * @returns {number} the position in `now` of the same text, or where the change that replaced it starts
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
 * Shows a text in a container through the reader it keeps there, drawing only what changed since it last showed one.
 * @param {Element} container
 * @param {string} text
 * @param {TextSetup} setup
 * @param {{ fade?: boolean, keepView?: boolean }} [options] fade: the text is a streamed reply, and what it adds fades
 *   in. keepView: the text is read in a scroll container whose view stays on what it shows: when the text is drawn
 *   again, the line at the view's top edge keeps its place on screen, through the drawing and the changes in height that
 *   follow it (images settling), until the person scrolls; kept by the container for later drawing.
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
        // Text the container already shows doesn't fade in again in a new reader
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
    containerSurface.reader.show(text);
    if (container.firstChild !== containerSurface.reader.element || container.childNodes.length !== 1) {
        container.replaceChildren(containerSurface.reader.element);
    }
    if (was?.view) hold(containerSurface, { ...was.view, at: mapPosition(was.text, text, was.view.at) });
    return containerSurface.reader;
}

/**
 * Takes a container's reader out, as when the container shows something else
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
 * @returns {Piece} a macro drawn as written
 */
function literalMacro(source) {
    return {
        draw() {
            const made = document.createElement('span');
            made.textContent = source;
            return made;
        },
        same: () => false,
    };
}

/** @type {TextSetup} plain text with markdown: no HTML, macros as written */
export const PLAIN_TEXT = { key: 'plain', grammar: { encodeTags: true }, html: () => undefined, macro: literalMacro };

/**
 * A reader of its own for a kind of text, for a place that keeps it. Drawn again when the settings it reads change, it
 * puts its new element where the one it had was: `element` is the one it has now.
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
        if (text !== null) made.show(text);
        was.element.replaceWith(made.element);
        was.stop();
    };
    redraws.set(made.element, redraw);
    return {
        get element() {
            return made.element;
        },
        show(nextText) {
            text = nextText;
            made.show(nextText);
        },
        positionAt: (node, offset) => made.positionAt(node, offset),
        stop: () => made.stop(),
    };
}

/**
 * A text drawn once, for a place that shows it and never updates it
 * @param {string} text
 * @param {TextSetup} setup
 * @returns {HTMLElement}
 */
export function renderedText(text, setup) {
    const surfaceReader = createReader(setup, setup.overlays?.() ?? []);
    surfaceReader.show(text);
    return surfaceReader.element;
}
