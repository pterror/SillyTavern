/** In viewport coordinates. `radii`: the corners' horizontal and vertical, from the top left clockwise. */
type Box = { top: number; right: number; bottom: number; left: number; radii?: readonly (readonly [number, number])[] };
type Point = readonly [number, number];

const OVERLAYS = ':popover-open, dialog:modal';
const REPLACED = 'img, video, canvas, svg, iframe';
const ARC_STEPS = 8;
// Undefined in Safari before 18, which has it prefixed.
const NO_FILTER = new Set<string | undefined>(['none', '', undefined]);
// How far into an overlay to look for what it shows: an overlay may be an unseen box around what is placed in it.
const DEPTH = 4;

const isClear = (color: string) => /^(transparent|rgba\(.*,\s*0\))$/.test(color);

/** Whether an element shows its own box, and not only what is in it. */
function isSeen(element: HTMLElement, style: CSSStyleDeclaration): boolean {
    return (
        element.matches(REPLACED) ||
        !isClear(style.backgroundColor) ||
        style.backgroundImage !== 'none' ||
        style.boxShadow !== 'none' ||
        !NO_FILTER.has(style.backdropFilter) ||
        (['Top', 'Right', 'Bottom', 'Left'] as const).some(
            (side) => parseFloat(style[`border${side}Width`]) > 0 && !isClear(style[`border${side}Color`]),
        )
    );
}

function boxOf(element: HTMLElement, style: CSSStyleDeclaration): Box {
    const { top, right, bottom, left, width, height } = element.getBoundingClientRect();
    const length = (value: string, side: number) =>
        Math.min(side / 2, value.endsWith('%') ? (parseFloat(value) * side) / 100 : parseFloat(value));
    const corner = (value: string) => {
        const [x = '0', y = x] = value.split(' ');
        return [length(x, width), length(y, height)] as const;
    };
    const { borderTopLeftRadius, borderTopRightRadius, borderBottomRightRadius, borderBottomLeftRadius } = style;
    const corners = [borderTopLeftRadius, borderTopRightRadius, borderBottomRightRadius, borderBottomLeftRadius];
    return { top, right, bottom, left, radii: corners.map(corner) };
}

/** What `element` shows: its box, if seen, with what is placed out of it; else what its children show. */
function shownBy(element: HTMLElement, depth = DEPTH): Box[] {
    const style = getComputedStyle(element);
    const box = boxOf(element, style);
    const isOwn = box.right > box.left && box.bottom > box.top && (depth === 0 || isSeen(element, style));
    const inner =
        depth === 0
            ? []
            : [...element.children].flatMap((child) => {
                  if (!(child instanceof HTMLElement) || !child.checkVisibility()) return [];
                  if (isOwn && !['absolute', 'fixed'].includes(getComputedStyle(child).position)) return [];
                  return shownBy(child, depth - 1);
              });
    return isOwn ? [box, ...inner] : inner;
}

/** The area of `boxes` in rectangles that don't overlap. */
function apart(boxes: readonly Box[]): Box[] {
    const edges = [...new Set(boxes.flatMap(({ top, bottom }) => [top, bottom]))].sort((a, b) => a - b);
    return edges.slice(1).flatMap((bottom, at) => {
        const top = edges[at]!;
        const row: Box[] = [];
        const across = boxes.filter((box) => box.top <= top && box.bottom >= bottom).sort((a, b) => a.left - b.left);
        for (const { left, right } of across) {
            const last = row.at(-1);
            if (last && left <= last.right) last.right = Math.max(last.right, right);
            else row.push({ top, right, bottom, left });
        }
        return row;
    });
}

/** What a box's rounded corners leave of it, but where another box has it. */
function outsideCorners(boxes: readonly Box[]): Point[][] {
    return boxes.flatMap((box) => {
        const { top, right, bottom, left, radii = [] } = box;
        const corners = [
            [left, top, 1, 1],
            [right, top, -1, 1],
            [right, bottom, -1, -1],
            [left, bottom, 1, -1],
        ] as const;
        return corners.flatMap(([x, y, towardX, towardY], at) => {
            const [across = 0, down = 0] = radii[at] ?? [];
            if (across <= 0 || down <= 0) return [];
            const [endX, endY] = [x + towardX * across, y + towardY * down];
            const isTaken = boxes.some(
                (other) =>
                    other !== box &&
                    other.left < Math.max(x, endX) &&
                    other.right > Math.min(x, endX) &&
                    other.top < Math.max(y, endY) &&
                    other.bottom > Math.min(y, endY),
            );
            if (isTaken) return [];
            const arc = Array.from({ length: ARC_STEPS + 1 }, (_, step): Point => {
                const angle = ((step / ARC_STEPS) * Math.PI) / 2;
                return [endX - towardX * across * Math.cos(angle), endY - towardY * down * Math.sin(angle)];
            });
            const corner: Point = [x, y];
            return [[corner, ...arc]];
        });
    });
}

/** The clip path that leaves the whole viewport of what is in an element at `origin` but for `holes`. */
export function pathAround(holes: readonly Box[], origin: { left: number; top: number }, view: Box): string {
    const rectangle = ({ top, right, bottom, left }: Box): Point[] => [
        [left, top],
        [right, top],
        [right, bottom],
        [left, bottom],
    ];
    const start: Point = [view.left, view.top];
    // One outline by the even-odd rule: it goes back to where it started after each part, so the ways there cancel out.
    const outline = [
        ...rectangle(view),
        start,
        ...[...apart(holes).map(rectangle), ...outsideCorners(holes)].flatMap((part) => [...part, part[0]!, start]),
    ];
    return `polygon(evenodd, ${outline.map(([x, y]) => `${x - origin.left}px ${y - origin.top}px`).join(', ')})`;
}

/**
 * Cuts away what is behind each open popover, modal dialog and element in full screen, so that only `background` shows
 * through it. Returns what ends that.
 */
export function cutBehind(document: Document, background: HTMLElement): () => void {
    const window = document.defaultView!;
    // In the order of the top layer, the lowest first.
    const open = new Set<HTMLElement>();
    const cut = new Map<HTMLElement, string>();
    let frame = 0;
    let drawn = '';

    const raise = (element: HTMLElement) => {
        open.delete(element);
        open.add(element);
    };
    /** Those open: one taken out of the document, or kept from opening, says nothing. */
    const overlays = () => {
        for (const element of open)
            if (!element.isConnected || !(element.matches(OVERLAYS) || element === document.fullscreenElement))
                open.delete(element);
        return [...open].filter((element) => element.checkVisibility());
    };
    const mend = (element: HTMLElement) => {
        cut.delete(element);
        element.style.clipPath = '';
    };
    const update = (stack: readonly HTMLElement[]) => {
        const view: Box = { top: 0, right: window.innerWidth, bottom: window.innerHeight, left: 0 };
        const within = (box: Box): Box => ({
            ...box,
            top: Math.max(box.top, view.top),
            right: Math.min(box.right, view.right),
            bottom: Math.min(box.bottom, view.bottom),
            left: Math.max(box.left, view.left),
        });
        const kept = new Set<HTMLElement>();
        const cutOut = (element: HTMLElement, holes: readonly Box[]) => {
            if (holes.length === 0) return;
            kept.add(element);
            const path = pathAround(holes, element.getBoundingClientRect(), view);
            if (cut.get(element) === path) return;
            cut.set(element, path);
            element.style.clipPath = path;
        };
        let above: Box[] = [];
        for (const element of stack.toReversed()) {
            cutOut(element, above);
            const shown = shownBy(element).map(within);
            above = [...above, ...shown.filter((box) => box.right > box.left && box.bottom > box.top)];
        }
        // What is in the top layer isn't clipped with the element that holds it.
        for (const layer of document.body.children)
            if (layer instanceof HTMLElement && layer !== background && !open.has(layer) && layer.checkVisibility())
                cutOut(layer, above);
        for (const element of [...cut.keys()].filter((element) => !kept.has(element))) mend(element);
    };
    const places = (stack: readonly HTMLElement[]) =>
        [...stack, ...cut.keys()]
            .map((element) => Object.values(element.getBoundingClientRect().toJSON() as object).join())
            .join(';');
    // No event tells of an overlay that moves with what it is anchored to, or of a page moving under it: each frame
    // compares, while one is open.
    const step = () => {
        const stack = overlays();
        if (places(stack) !== drawn) {
            update(stack);
            drawn = places(stack);
        }
        frame = stack.length > 0 ? window.requestAnimationFrame(step) : 0;
    };
    const changed = () => {
        drawn = '?';
        if (frame === 0) frame = window.requestAnimationFrame(step);
    };
    // `beforetoggle` comes in the order of the top layer; not every browser has it for dialogs.
    const toggled = (event: Event) => {
        const element = event.target;
        if (!(element instanceof HTMLElement)) return;
        const isOpening = 'newState' in event && event.newState === 'open';
        if (isOpening && (event.type === 'beforetoggle' || !open.has(element))) raise(element);
        changed();
    };
    const filled = () => {
        const element = document.fullscreenElement;
        if (element instanceof HTMLElement) raise(element);
        changed();
    };
    const listening = new AbortController();
    const captured = { capture: true, signal: listening.signal };
    for (const type of ['beforetoggle', 'toggle', 'close']) document.addEventListener(type, toggled, captured);
    document.addEventListener('fullscreenchange', filled, captured);
    window.addEventListener('resize', changed, captured);
    for (const element of document.querySelectorAll<HTMLElement>(OVERLAYS)) raise(element);
    changed();
    return () => {
        listening.abort();
        window.cancelAnimationFrame(frame);
        for (const element of [...cut.keys()]) mend(element);
    };
}
