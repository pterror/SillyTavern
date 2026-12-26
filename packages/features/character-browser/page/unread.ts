type Box = { left: number; right: number; top: number; bottom: number };
type Point = [number, number];

const highest = (boxes: Box[]) => Math.max(...boxes.map((box) => box.bottom));

/** The line before box `index` of a grid, or after its last: a step where that box isn't the first of its row. */
export function dividerPoints(boxes: Box[], index: number, left: number, right: number): Point[] {
    const first = boxes[index];
    if (!first) {
        const bottom = highest(boxes);
        return [
            [left, bottom],
            [right, bottom],
        ];
    }
    const isInRow = (box: Box | undefined) => box !== undefined && Math.abs(box.top - first.top) < 2;
    let start = index;
    let end = index;
    while (isInRow(boxes[start - 1])) start--;
    while (isInRow(boxes[end + 1])) end++;
    const top = start > 0 ? (highest(boxes.slice(0, start)) + first.top) / 2 : first.top;
    if (start === index)
        return [
            [left, top],
            [right, top],
        ];
    const rowBottom = highest(boxes.slice(start, end + 1));
    const below = boxes[end + 1];
    const bottom = below ? (rowBottom + below.top) / 2 : rowBottom;
    const split = (boxes[index - 1]!.right + first.left) / 2;
    return [
        [left, bottom],
        [split, bottom],
        [split, top],
        [right, top],
    ];
}

/** The lines between `points`, but for what is in `gap`. */
export function dividerSegments(points: Point[], gap: Box): [Point, Point][] {
    const segments: [Point, Point][] = [];
    for (const [index, a] of points.slice(0, -1).entries()) {
        const b = points[index + 1]!;
        const isLevel = a[1] === b[1];
        const [along, across] = isLevel ? [0, 1] : [1, 0];
        const from = Math.min(a[along]!, b[along]!);
        const to = Math.max(a[along]!, b[along]!);
        const [gapFrom, gapTo] = isLevel ? [gap.left, gap.right] : [gap.top, gap.bottom];
        const [low, high] = isLevel ? [gap.top, gap.bottom] : [gap.left, gap.right];
        if (a[across]! < low || a[across]! > high || to <= gapFrom || from >= gapTo) {
            segments.push([a, b]);
            continue;
        }
        const point = (value: number): Point => (isLevel ? [value, a[1]] : [a[0], value]);
        if (from < gapFrom) segments.push([point(from), point(gapFrom)]);
        if (to > gapTo) segments.push([point(gapTo), point(to)]);
    }
    return segments;
}

const px = (value: number) => `${value}px`;

export type UnreadPorts = {
    label: string;
    // Whether the list is in sight.
    shown(): boolean;
    // The user has seen the rows down from the top.
    read(rows: string[]): void;
    // Those from the first to `position` weren't.
    unread(position: number): void;
};

/**
 * The line between the rows of `list` that the user hasn't seen, which are at its top, and those they have. They are
 * seen once the list is scrolled to its top; the line stays as long as `visit` is the same. Alt+click makes the row and
 * those before it unseen again.
 */
export function createUnread(list: HTMLElement, ports: UnreadPorts) {
    let undraw = () => {};
    // `left`: those above the line, of `known`. `untold`: those the user hasn't seen, as far as was told.
    let drawn: { visit: string; known: Set<string>; left: Set<string>; untold: Set<string> } | null = null;
    // Alt+click at the top counts until the list is scrolled.
    let isHeld = false;

    const draw = (visit: string, unread: readonly string[]) => {
        undraw();
        if (drawn?.visit !== visit) {
            drawn = { visit, known: new Set(), left: new Set(), untold: new Set() };
            isHeld = false;
        }
        const { known, left, untold } = drawn;
        const isUnread = new Set(unread);
        const rows = [...list.children].filter(
            (row): row is HTMLElement => row instanceof HTMLElement && row.dataset['searchResultId'] !== undefined,
        );
        if (rows.length === 0) return;
        const ids = rows.map((row) => row.dataset['searchResultId']!);
        for (const id of ids) {
            if (known.has(id)) continue;
            known.add(id);
            if (!isUnread.has(id)) continue;
            left.add(id);
            untold.add(id);
        }

        const divider = document.createElement('div');
        divider.className = 'search_unread_divider';
        divider.setAttribute('role', 'separator');
        divider.setAttribute('aria-label', ports.label);
        const segments = Array.from({ length: 6 }, () => {
            const segment = document.createElement('span');
            segment.className = 'search_unread_segment';
            return segment;
        });
        const caption = document.createElement('span');
        caption.className = 'search_unread_label';
        caption.textContent = ports.label;
        divider.append(...segments, caption);

        const position = () => {
            const boundary = ids.findLastIndex((id) => left.has(id)) + 1;
            if (boundary === 0) {
                divider.remove();
                return;
            }
            const anchorRow = rows[Math.min(boundary, rows.length - 1)]!;
            if (divider.parentElement !== anchorRow) anchorRow.prepend(divider);
            if (list.clientHeight === 0) return;
            const boxes = rows.map((row) => row.getBoundingClientRect());
            const anchor = anchorRow.getBoundingClientRect();
            const originX = anchor.left + anchorRow.clientLeft;
            const originY = anchor.top + anchorRow.clientTop;
            const listLeft = list.getBoundingClientRect().left + list.clientLeft;
            const style = getComputedStyle(list);
            const points = dividerPoints(
                boxes,
                boundary,
                listLeft + parseFloat(style.paddingLeft),
                listLeft + list.clientWidth - parseFloat(style.paddingRight),
            );
            const center = listLeft + list.clientWidth / 2;
            const arm = points.find((from, index) => {
                const to = points[index + 1];
                return to !== undefined && from[1] === to[1] && center >= from[0] && center <= to[0];
            });
            caption.style.left = px(center - originX);
            caption.style.top = px((arm ?? points.at(-1)!)[1] - originY);
            const captionBox = caption.getBoundingClientRect();
            const lines = dividerSegments(points, {
                left: captionBox.left - 4,
                right: captionBox.right + 4,
                top: captionBox.top - 2,
                bottom: captionBox.bottom + 2,
            });
            for (const [index, segment] of segments.entries()) {
                const line = lines[index];
                segment.hidden = !line;
                if (!line) continue;
                const [from, to] = line;
                segment.style.left = px(Math.min(from[0], to[0]) - originX);
                segment.style.top = px(Math.min(from[1], to[1]) - originY);
                segment.style.width = px(Math.max(2, Math.abs(to[0] - from[0])));
                segment.style.height = px(Math.max(2, Math.abs(to[1] - from[1])));
            }
        };
        position();
        const resizes = new ResizeObserver(position);
        for (const each of new Set([list, rows[0]!, rows.at(-1)!])) resizes.observe(each);

        const seen = (isScrolled: boolean) => {
            if (document.visibilityState !== 'visible' || list.clientHeight === 0 || !ports.shown()) return;
            if (list.scrollTop > 1) {
                isHeld = false;
                return;
            }
            if (isHeld && !isScrolled) return;
            isHeld = false;
            const now = ids.filter((id) => untold.delete(id));
            if (now.length > 0) ports.read(now);
        };
        const inSight = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) seen(false);
            },
            { root: list },
        );
        inSight.observe(rows[0]!);
        const onScroll = () => {
            seen(true);
        };
        const onReturn = () => {
            seen(false);
        };
        const onClick = (event: MouseEvent) => {
            if (!event.altKey) return;
            const index = rows.findIndex((row) => row.contains(event.target as Node));
            if (index === -1) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            isHeld = true;
            left.clear();
            untold.clear();
            for (const id of ids.slice(0, index + 1)) {
                left.add(id);
                untold.add(id);
            }
            ports.unread(Number(rows[index]!.dataset['listPosition']));
            position();
        };
        list.addEventListener('scroll', onScroll, { passive: true });
        list.addEventListener('click', onClick, true);
        document.addEventListener('visibilitychange', onReturn);
        window.addEventListener('focus', onReturn);
        undraw = () => {
            divider.remove();
            resizes.disconnect();
            inSight.disconnect();
            list.removeEventListener('scroll', onScroll);
            list.removeEventListener('click', onClick, true);
            document.removeEventListener('visibilitychange', onReturn);
            window.removeEventListener('focus', onReturn);
            undraw = () => {};
        };
    };
    return {
        draw,
        dispose: () => {
            undraw();
        },
    };
}
