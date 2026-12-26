/** @typedef {{top: number, right: number, bottom: number, left: number, radii?: [number, number][]}} Rect */

const ARC_STEPS = 8;

/** @type {Map<HTMLElement, Map<string, Rect | Rect[]>>} */
const holes = new Map();

/**
 * Outline to cut holes from, in element coordinates, for elements that paint outside their box. Default: the box.
 * @type {WeakMap<HTMLElement, Rect>}
 */
const rings = new WeakMap();

/**
 * @param {Rect[]} rects
 * @returns {Rect[]}
 */
function disjointRects(rects) {
    const ys = [...new Set(rects.flatMap(r => [r.top, r.bottom]))].sort((a, b) => a - b);
    /** @type {Rect[]} */
    const out = [];
    for (let i = 0; i + 1 < ys.length; i++) {
        const top = ys[i];
        const bottom = ys[i + 1];
        const spans = rects
            .filter(r => r.top <= top && r.bottom >= bottom)
            .map(r => [r.left, r.right])
            .sort((a, b) => a[0] - b[0]);
        for (const [left, right] of spans) {
            const last = out.length ? out[out.length - 1] : null;
            if (last && last.top === top && last.bottom === bottom && left <= last.right) {
                last.right = Math.max(last.right, right);
            } else {
                out.push({ top, right, bottom, left });
            }
        }
    }
    return out;
}

/**
 * @param {Rect[]} rects
 * @returns {number[][][]}
 */
function roundedCorners(rects) {
    const out = [];
    for (const r of rects) {
        if (!r.radii) continue;
        const corners = [[r.left, r.top, 1, 1], [r.right, r.top, -1, 1], [r.right, r.bottom, -1, -1], [r.left, r.bottom, 1, -1]];
        for (const [i, [x, y, dx, dy]] of corners.entries()) {
            const [rx, ry] = r.radii[i];
            if (!(rx > 0 && ry > 0)) continue;
            const square = { left: Math.min(x, x + dx * rx), right: Math.max(x, x + dx * rx), top: Math.min(y, y + dy * ry), bottom: Math.max(y, y + dy * ry) };
            const touches = rects.some(o => o !== r && o.left < square.right && o.right > square.left && o.top < square.bottom && o.bottom > square.top);
            if (touches) continue;
            const points = [[x, y]];
            for (let step = 0; step <= ARC_STEPS; step++) {
                const angle = step / ARC_STEPS * Math.PI / 2;
                points.push([x + dx * rx * (1 - Math.cos(angle)), y + dy * ry * (1 - Math.sin(angle))]);
            }
            out.push(points);
        }
    }
    return out;
}

/** @param {HTMLElement} el */
function apply(el) {
    const own = holes.get(el);
    const rects = own ? [...own.values()].flat() : [];
    if (rects.length === 0) {
        holes.delete(el);
        if (el.dataset.underlayClip !== undefined) {
            delete el.dataset.underlayClip;
            el.style.clipPath = '';
        }
        return;
    }
    const ring = rings.get(el);
    const start = ring ? `${ring.left}px ${ring.top}px` : '0 0';
    const outline = ring
        ? [[ring.left, ring.top], [ring.right, ring.top], [ring.right, ring.bottom], [ring.left, ring.bottom]].map(([x, y]) => `${x}px ${y}px`).join(', ')
        : '0 0, 100% 0, 100% 100%, 0 100%';
    const cut = [
        ...disjointRects(rects).map(r => [[r.left, r.top], [r.right, r.top], [r.right, r.bottom], [r.left, r.bottom]]),
        ...roundedCorners(rects),
    ]
        .map(points => [...points, points[0]].map(([x, y]) => `${x}px ${y}px`).join(', ') + `, ${start}`)
        .join(', ');
    const clipPath = `polygon(evenodd, ${outline}, ${start}, ${cut})`;
    if (el.dataset.underlayClip !== clipPath) {
        el.dataset.underlayClip = clipPath;
        el.style.clipPath = clipPath;
    }
}

/**
 * @param {HTMLElement} el
 * @param {string} source
 * @param {Rect[]} rects
 * @param {Rect} [ring] outline to cut `rects` from, in element coordinates; default: the element's box
 */
export function setHoles(el, source, rects, ring) {
    if (ring) rings.set(el, ring); else rings.delete(el);
    if (rects.length === 0) {
        holes.get(el)?.delete(source);
    } else {
        if (!holes.has(el)) {
            holes.set(el, new Map());
        }
        holes.get(el).set(source, rects);
    }
    apply(el);
}
