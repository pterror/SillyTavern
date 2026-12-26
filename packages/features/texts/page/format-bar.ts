import type { Extension } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { modifierHeld } from '@pterror/interact-keybinds/modifier-held';
import { isMac } from '@pterror/interact-keybinds/modifiers';
import { keyHints } from '@pterror/interact-text/key-hints';
import { keyboardInset } from '@pterror/interact-text/keyboard-inset';
import { renderButtons, showState } from '@pterror/interact-text/tool-buttons';
import type { Tool, ToolButton } from '@pterror/interact-text/tool-buttons';

type Box = { readonly top: number; readonly right: number; readonly bottom: number; readonly left: number };

/** From the bar to the selection and to the edges of the window, in px. */
const MARGIN = 8;
const PINNED = 'format-bar-pinned';
const HEIGHT = '--formatBarHeight';

/**
 * Where a floating bar goes: above the selection's first line, or below its last where there is no room; centered on
 * the selection; within `area`. All in px from the window's corner.
 */
export function floatingPlace({
    start,
    end,
    width,
    height,
    area,
}: Readonly<{ start: Box; end: Box; width: number; height: number; area: Box }>): { left: number; top: number } {
    const above = start.top - MARGIN - height;
    const wanted = above >= area.top + MARGIN ? above : end.bottom + MARGIN;
    const center = (Math.min(start.left, end.left) + Math.max(start.right, end.right)) / 2;
    return {
        left: Math.max(area.left + MARGIN, Math.min(center - width / 2, area.right - MARGIN - width)),
        top: Math.max(area.top + MARGIN, Math.min(wanted, area.bottom - MARGIN - height)),
    };
}

/** What a keyboard on the screen and pinching leave to see. */
function visibleArea(): Box {
    const { visualViewport: viewport } = window;
    if (viewport === null) return { top: 0, left: 0, right: innerWidth, bottom: innerHeight };
    return {
        top: viewport.offsetTop,
        left: viewport.offsetLeft,
        right: viewport.offsetLeft + viewport.width,
        bottom: viewport.offsetTop + viewport.height,
    };
}

/** Tab goes on from `source` to the popover. TypeScript's types lack the option. */
const openFrom = (popover: HTMLElement, source: HTMLElement): void =>
    (popover as { showPopover: (options: { source: HTMLElement }) => void }).showPopover({ source });

export type FormatBarOptions = {
    /** Asked at each focus. */
    readonly tools: () => readonly Tool[];
    readonly label: () => string;
    /** The keys of a tool, as shown. */
    readonly keyOf: (tool: string) => readonly string[] | undefined;
};

/**
 * The window's one bar of formatting tools, for whichever editor has the focus. With a mouse it floats at a selection;
 * on touch it is pinned above the keyboard, away from the system's own selection menu.
 */
export function createFormatBar(): (options: FormatBarOptions) => Extension {
    let attached: { view: EditorView; options: FormatBarOptions; buttons: readonly ToolButton[] } | null = null;
    /** What an editor was last pressed with. */
    let pointer: 'touch' | 'mouse' | null = null;
    let isSelecting = false;
    let frame = 0;
    /** The caret is to be brought clear of the pinned bar. */
    let isCaretHidden = false;
    let shownHeight = 0;
    let bar: { element: HTMLElement; inset: ReturnType<typeof keyboardInset> } | null = null;
    const buttonsChanged = new Set<() => void>();

    const isTouch = () => (pointer ?? (matchMedia('(pointer: coarse)').matches ? 'touch' : 'mouse')) === 'touch';
    const isOpen = (element: HTMLElement) => element.matches(':popover-open');
    const isWithin = (target: EventTarget | null, view: EditorView): boolean =>
        target instanceof Node && (view.dom.contains(target) || bar?.element.contains(target) === true);

    const schedule = () => {
        if (frame === 0) frame = requestAnimationFrame(update);
    };

    /** Leaves room for the pinned bar in the page. */
    const keepClear = (height: number) => {
        if (height === shownHeight) return;
        shownHeight = height;
        const { style } = document.documentElement;
        if (height === 0) style.removeProperty(HEIGHT);
        else style.setProperty(HEIGHT, `${height}px`);
    };

    const isWanted = (): boolean => {
        if (attached === null || attached.buttons.length === 0) return false;
        return isTouch() || (!isSelecting && !attached.view.state.selection.main.empty);
    };

    function update() {
        frame = 0;
        if (bar === null) return;
        const { element, inset } = bar;
        if (attached === null || !isWanted()) {
            keepClear(0);
            if (isOpen(element)) element.hidePopover();
            return;
        }
        const { view, buttons } = attached;
        const isPinned = isTouch();
        for (const { button, tool } of buttons) showState(button, tool, view.state);
        element.classList.toggle(PINNED, isPinned);
        if (!isOpen(element)) openFrom(element, view.dom);
        if (isPinned) {
            Object.assign(element.style, { left: '', top: '', bottom: `${inset.get()}px` });
            keepClear(element.offsetHeight);
            if (!isCaretHidden) return;
            isCaretHidden = false;
            view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: 'nearest' }) });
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
        Object.assign(element.style, { left: `${left}px`, top: `${top}px`, bottom: '' });
    }

    /**
     * The bar stays on top when a popover opens while the editor keeps the focus (an expanded field's layer); what
     * opens inside the editor, its tooltips, stays above the bar.
     */
    const onToggle = (event: ToggleEvent) => {
        if (event.newState !== 'open' || attached === null || bar === null) return;
        const { target } = event;
        if (target === bar.element || !(target instanceof Node) || attached.view.dom.contains(target)) return;
        if (!isOpen(bar.element) || !attached.view.hasFocus) return;
        bar.element.hidePopover();
        openFrom(bar.element, attached.view.dom);
    };

    const made = (): NonNullable<typeof bar> => {
        if (bar !== null) return bar;
        const element = document.createElement('div');
        element.className = 'format-bar';
        element.popover = 'manual';
        element.role = 'toolbar';
        keyHints({
            buttons: {
                get: () => attached?.buttons ?? [],
                watch(listener) {
                    buttonsChanged.add(listener);
                    return () => buttonsChanged.delete(listener);
                },
            },
            keyOf: (tool) => attached?.options.keyOf(tool),
            held: modifierHeld({ modifier: isMac ? 'Meta' : 'Control' }),
        });
        element.addEventListener('focusout', (event) => {
            if (attached !== null && !isWithin(event.relatedTarget, attached.view)) detach(attached.view);
        });
        const onResize = () => {
            if (isTouch()) isCaretHidden = true;
            schedule();
        };
        window.visualViewport?.addEventListener('resize', onResize);
        window.visualViewport?.addEventListener('scroll', schedule);
        window.addEventListener('resize', onResize);
        const onScroll = () => {
            if (attached !== null) schedule();
        };
        document.addEventListener('scroll', onScroll, { capture: true, passive: true });
        const onDown = (event: PointerEvent) => {
            if (!(event.target instanceof Element) || event.target.closest('.cm-editor') === null) return;
            pointer = event.pointerType === 'mouse' ? 'mouse' : 'touch';
            isSelecting = pointer === 'mouse';
            schedule();
        };
        document.addEventListener('pointerdown', onDown, true);
        const onUp = () => {
            if (!isSelecting) return;
            isSelecting = false;
            schedule();
        };
        window.addEventListener('pointerup', onUp, true);
        window.addEventListener('pointercancel', onUp, true);
        document.addEventListener('toggle', onToggle, true);
        bar = { element, inset: keyboardInset() };
        return bar;
    };

    const attach = (view: EditorView, options: FormatBarOptions) => {
        if (attached?.view === view) return;
        const { element } = made();
        // What is outside an open modal dialog is inert.
        const host = view.dom.closest('dialog') ?? document.body;
        if (element.parentElement !== host) {
            if (isOpen(element)) element.hidePopover();
            host.append(element);
        }
        attached = { view, options, buttons: renderButtons(element, view, options.tools()) };
        element.ariaLabel = options.label();
        for (const listener of buttonsChanged) listener();
        isCaretHidden = isTouch();
        schedule();
    };

    const detach = (view: EditorView) => {
        if (attached?.view !== view) return;
        attached = null;
        // Not at once: the focus may be on its way to another editor.
        schedule();
    };

    return (options) => [
        ViewPlugin.define((view) => {
            const onFocusIn = () => {
                attach(view, options);
            };
            const onFocusOut = (event: FocusEvent) => {
                if (!isWithin(event.relatedTarget, view)) detach(view);
            };
            view.dom.addEventListener('focusin', onFocusIn);
            view.dom.addEventListener('focusout', onFocusOut);
            return {
                update({ selectionSet, docChanged, geometryChanged }) {
                    if (attached?.view === view && (selectionSet || docChanged || geometryChanged)) schedule();
                },
                destroy() {
                    view.dom.removeEventListener('focusin', onFocusIn);
                    view.dom.removeEventListener('focusout', onFocusOut);
                    detach(view);
                },
            };
        }),
        EditorView.scrollMargins.of((view) =>
            attached?.view === view && bar?.element.matches(`.${PINNED}:popover-open`) === true
                ? { bottom: bar.element.offsetHeight }
                : null,
        ),
    ];
}
