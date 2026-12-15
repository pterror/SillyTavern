import { drawButtons, isMac, keyHints, keyboardInset, modifierHeld, showState, view as cmView } from '../../live-editor-lib.js';

// One formatting bar for the window, following the editor that has focus. With a mouse it floats by the selection
// while text is selected; on touch it is pinned above the on-screen keyboard while an editor has focus, away from the
// selection menu the system draws by the selection.

const { EditorView, ViewPlugin } = cmView;

/**
 * @typedef {import('@codemirror/view').EditorView} View
 * @typedef {import('@pterror/interact-editor/tool-buttons').Tool} Tool
 * @typedef {import('@pterror/interact-editor/tool-buttons').Drawn} Drawn
 * @typedef {{ top: number, right: number, bottom: number, left: number }} Box
 */

/**
 * What an editor gives the bar
 * @typedef {object} FormatBarOptions
 * @property {() => readonly Tool[]} tools what the bar shows for the editor, read each time the editor gets focus
 * @property {() => string} label what the bar is, for assistive technology
 * @property {(id: string) => readonly string[] | undefined} keyOf a tool's key, as its command is bound
 */

/** Room between the bar and the selection, and between the bar and the window's edges, in CSS pixels */
const MARGIN = 8;

/** Marks a surface the drawer stack doesn't cut what lies behind for: a strip of controls, not an overlay */
const COVERS_NOTHING = 'coversNothing';

/** @type {{ view: View, options: FormatBarOptions, buttons: readonly Drawn[] } | null} */
let attached = null;
/** @type {'touch' | 'pointer' | null} the kind of pointer last pressed on an editor; none before any */
let lastPointer = null;
/** Whether a mouse button pressed on an editor is still down, so a selection is still being drawn */
let selecting = false;
let frame = 0;
/** Whether the caret is to be scrolled clear of the pinned bar once it is drawn */
let revealCaret = false;

/** @type {{ element: HTMLElement, inset: ReturnType<typeof keyboardInset>, buttonsChanged: Set<() => void> } | null} */
let bar = null;

/** @returns {boolean} whether the bar is pinned above the keyboard rather than floating by the selection */
function touchMode() {
    return (lastPointer ?? (matchMedia('(pointer: coarse)').matches ? 'touch' : 'pointer')) === 'touch';
}

/**
 * Where the floating bar goes: above the selection's first line, centered on its span, below its last line when there
 * is no room above, and never past the visible area's edges less the margin
 * @param {Readonly<{ start: Box, end: Box, width: number, height: number, area: Box }>} at the selection's first and
 *   last positions, the bar's size and the visible area, in the window's CSS pixels
 * @returns {{ left: number, top: number }}
 */
export function floatingPlace({ start, end, width, height, area }) {
    const above = start.top - MARGIN - height;
    const wanted = above >= area.top + MARGIN ? above : end.bottom + MARGIN;
    const top = Math.max(area.top + MARGIN, Math.min(wanted, area.bottom - MARGIN - height));
    const center = (Math.min(start.left, end.left) + Math.max(start.right, end.right)) / 2;
    const left = Math.max(area.left + MARGIN, Math.min(center - width / 2, area.right - MARGIN - width));
    return { left, top };
}

/** @returns {Box} the part of the window shown, which an on-screen keyboard or a zoom makes smaller */
function visibleArea() {
    const viewport = window.visualViewport;
    if (!viewport) return { top: 0, left: 0, right: innerWidth, bottom: innerHeight };
    return {
        top: viewport.offsetTop,
        left: viewport.offsetLeft,
        right: viewport.offsetLeft + viewport.width,
        bottom: viewport.offsetTop + viewport.height,
    };
}

function schedule() {
    if (!frame) frame = requestAnimationFrame(update);
}

/** @returns {NonNullable<typeof bar>} */
function made() {
    if (bar) return bar;
    const element = document.createElement('div');
    element.className = 'format-bar';
    element.popover = 'manual';
    element.setAttribute('role', 'toolbar');
    element.dataset[COVERS_NOTHING] = '';
    /** @type {Set<() => void>} */
    const buttonsChanged = new Set();
    keyHints({
        buttons: {
            get: () => attached?.buttons ?? [],
            watch(listener) {
                buttonsChanged.add(listener);
                return () => buttonsChanged.delete(listener);
            },
        },
        keyOf: id => attached?.options.keyOf(id),
        held: modifierHeld({ modifier: isMac ? 'Meta' : 'Control' }),
    });
    element.addEventListener('focusout', (event) => {
        if (attached && !isWithin(event.relatedTarget, attached.view)) detach(attached.view);
    });
    const inset = keyboardInset();
    const resized = () => {
        if (touchMode()) revealCaret = true;
        schedule();
    };
    window.visualViewport?.addEventListener('resize', resized);
    window.visualViewport?.addEventListener('scroll', schedule);
    window.addEventListener('resize', resized);
    document.addEventListener('scroll', () => attached && schedule(), { capture: true, passive: true });
    document.addEventListener('pointerdown', (event) => {
        if (!(event.target instanceof Element) || !event.target.closest('.cm-editor')) return;
        lastPointer = event.pointerType === 'mouse' ? 'pointer' : 'touch';
        selecting = event.pointerType === 'mouse';
        schedule();
    }, true);
    const released = () => {
        if (!selecting) return;
        selecting = false;
        schedule();
    };
    window.addEventListener('pointerup', released, true);
    window.addEventListener('pointercancel', released, true);
    document.addEventListener('toggle', resurface, true);
    bar = { element, inset, buttonsChanged };
    return bar;
}

/**
 * @param {EventTarget | null} target
 * @param {View} view
 * @returns {boolean} whether focus going to the target stays with the editor or the bar
 */
function isWithin(target, view) {
    return target instanceof Node && (view.dom.contains(target) || !!bar?.element.contains(target));
}

/**
 * Puts the bar back on top when a surface opens over the editor it serves and the editor keeps focus, as a layer an
 * expanded field moves to does; one the editor draws itself (its tooltips) stays above the bar
 * @param {Event} event
 */
function resurface(event) {
    if (!(event instanceof ToggleEvent) || event.newState !== 'open' || !attached || !bar) return;
    const opened = event.target;
    if (opened === bar.element || !(opened instanceof Node) || attached.view.dom.contains(opened)) return;
    if (!bar.element.matches(':popover-open') || !attached.view.hasFocus) return;
    bar.element.hidePopover();
    bar.element.showPopover({ source: attached.view.dom });
}

/**
 * Has the bar serve an editor, which has focus
 * @param {View} view
 * @param {FormatBarOptions} options
 */
function attach(view, options) {
    if (attached?.view === view) return;
    const { element, buttonsChanged } = made();
    // Outside a modal dialog the bar would be inert while the dialog is open, so it goes in the editor's.
    const host = view.dom.closest('dialog') ?? document.body;
    if (element.parentElement !== host) {
        if (element.matches(':popover-open')) element.hidePopover();
        host.append(element);
    }
    attached = { view, options, buttons: drawButtons(element, view, options.tools()) };
    element.setAttribute('aria-label', options.label());
    for (const listener of buttonsChanged) listener();
    revealCaret = touchMode();
    schedule();
}

/**
 * Takes the bar from an editor, if it serves it
 * @param {View} view
 */
function detach(view) {
    if (attached?.view !== view) return;
    attached = null;
    // Not at once: focus going from one editor to another would hide the bar for a frame, and move the main area.
    schedule();
}

/** @type {number} the height the main area keeps clear at its bottom, in CSS pixels */
let layoutBottom = 0;

/** @param {number} height */
function keepClear(height) {
    if (height === layoutBottom) return;
    layoutBottom = height;
    // The main area ends above the pinned bar, so the chat box isn't under it.
    if (height) document.documentElement.style.setProperty('--layoutBottom', `${height}px`);
    else document.documentElement.style.removeProperty('--layoutBottom');
}

/** @returns {boolean} whether the bar is shown for the editor it serves */
function wanted() {
    if (!attached || attached.buttons.length === 0) return false;
    if (touchMode()) return true;
    return !selecting && !attached.view.state.selection.main.empty;
}

function update() {
    frame = 0;
    if (!bar) return;
    const { element } = bar;
    if (!attached || !wanted()) {
        keepClear(0);
        if (element.matches(':popover-open')) element.hidePopover();
        return;
    }
    const { view, buttons } = attached;
    const pinned = touchMode();
    for (const { button, tool } of buttons) showState(button, tool, view.state);
    element.classList.toggle('format-bar-pinned', pinned);
    if (!element.matches(':popover-open')) element.showPopover({ source: view.dom });
    if (pinned) {
        element.style.left = '';
        element.style.top = '';
        element.style.bottom = `${bar.inset.get()}px`;
        keepClear(element.offsetHeight);
        if (revealCaret) {
            revealCaret = false;
            view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: 'nearest' }) });
        }
        return;
    }
    keepClear(0);
    const { from, to } = view.state.selection.main;
    const around = view.dom.getBoundingClientRect();
    const { width, height } = element.getBoundingClientRect();
    const { left, top } = floatingPlace({
        start: view.coordsAtPos(from, 1) ?? around,
        end: view.coordsAtPos(to, -1) ?? around,
        width,
        height,
        area: visibleArea(),
    });
    element.style.bottom = '';
    element.style.left = `${left}px`;
    element.style.top = `${top}px`;
}

/**
 * The bar for an editor: it serves the editor while focus is in it, and keeps the caret clear of the bar when pinned
 * @param {FormatBarOptions} options
 * @returns {import('@codemirror/state').Extension}
 */
export function formatBar(options) {
    return [
        ViewPlugin.define((view) => {
            const focused = () => attach(view, options);
            /** @param {FocusEvent} event */
            const left = (event) => {
                if (!isWithin(event.relatedTarget, view)) detach(view);
            };
            view.dom.addEventListener('focusin', focused);
            view.dom.addEventListener('focusout', left);
            if (view.dom.contains(document.activeElement)) attach(view, options);
            return {
                update(update) {
                    if (attached?.view === view && (update.selectionSet || update.docChanged || update.geometryChanged)) schedule();
                },
                destroy() {
                    view.dom.removeEventListener('focusin', focused);
                    view.dom.removeEventListener('focusout', left);
                    detach(view);
                },
            };
        }),
        EditorView.scrollMargins.of(view => (attached?.view === view && bar?.element.matches('.format-bar-pinned:popover-open')
            ? { bottom: bar.element.offsetHeight }
            : null)),
    ];
}
