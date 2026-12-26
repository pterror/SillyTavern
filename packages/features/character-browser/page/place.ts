import { onceQuiet } from '@st/page/quiet';
import type { Place } from '../protocol.ts';

const STORE_AFTER_MS = 300;

const rowsOf = (list: HTMLElement) => [...list.querySelectorAll<HTMLElement>('[data-search-result-id]')];
const viewTop = (list: HTMLElement) => list.getBoundingClientRect().top + list.clientTop;

/** The first row in sight. */
function placeInView(list: HTMLElement): Place | null {
    const top = viewTop(list);
    const row = rowsOf(list).find((each) => each.getBoundingClientRect().bottom > top);
    if (!row) return null;
    const box = row.getBoundingClientRect();
    return {
        row: String(row.dataset['searchResultId']),
        position: Number(row.dataset['listPosition']),
        offset: Math.round(box.top - top),
        height: Math.round(box.height),
    };
}

// The place's row, else the one that is where it was.
function placeRow(list: HTMLElement, place: Place): HTMLElement | undefined {
    const rows = rowsOf(list);
    return (
        rows.find((row) => row.dataset['searchResultId'] === place.row) ??
        rows.find((row) => Number(row.dataset['listPosition']) === place.position)
    );
}

// Where the row is in the rows, however far they are scrolled.
const topInList = (list: HTMLElement, row: HTMLElement) =>
    list.scrollTop + row.getBoundingClientRect().top - viewTop(list);

// Not limited to where the list can scroll.
function placeScrollTop(list: HTMLElement, row: HTMLElement, { offset, height }: Place): number {
    const box = row.getBoundingClientRect();
    const isResized = offset < 0 && height > 0 && Math.round(box.height) !== height;
    return list.scrollTop + box.top - viewTop(list) - (isResized ? (offset * box.height) / height : offset);
}

/**
 * Keeps the row at the top of `list` where it is, however the rows around it change, until the user scrolls. `shown`:
 * whether the list is in sight. `store`: called some time after the place changed.
 */
export function createPlace(list: HTMLElement, shown: () => boolean, store: (place: Place | null) => void) {
    let place: Place | null = null;
    // `topInList` of the place's row when it was last scrolled to or from.
    let at: number | null = null;
    const storing = onceQuiet(() => {
        store(place);
    }, STORE_AFTER_MS);
    // Until two frames passed without a resize, scrolls come from the layout and not from the user.
    let settling = 0;
    // Other rows are on their way, so that what is in sight isn't a place.
    let isAway = false;

    const isShown = () => !isAway && list.clientHeight > 0 && shown();
    const forget = () => {
        place = null;
        at = null;
        storing.drop();
    };
    const set = (to: Place | null) => {
        place = to;
        const row = to && placeRow(list, to);
        at = row ? topInList(list, row) : null;
        storing.ask();
    };
    const settle = () => {
        cancelAnimationFrame(settling);
        settling = requestAnimationFrame(() => {
            settling = requestAnimationFrame(() => {
                settling = 0;
                if (!place && isShown()) set(placeInView(list));
            });
        });
    };
    /** Scrolls back to the place. */
    const show = () => {
        if (!place || !isShown()) return;
        const row = placeRow(list, place);
        if (!row) {
            set(placeInView(list));
            return;
        }
        list.scrollTop = placeScrollTop(list, row, place);
        at = topInList(list, row);
        const position = Number(row.dataset['listPosition']);
        if (row.dataset['searchResultId'] !== place.row) set(placeInView(list));
        else if (position !== place.position) {
            // At once: the server looks where it was for if the row goes.
            set({ ...place, position });
            storing.now();
        }
    };
    /** Scrolls back to the place if the rows moved it. To scroll at all would end a scroll that is still going on. */
    const backIfMoved = (): boolean => {
        const row = place && isShown() ? placeRow(list, place) : undefined;
        const isWhere = row !== undefined && at !== null && Math.abs(topInList(list, row) - at) < 1;
        if (settling === 0 && isWhere && row.dataset['searchResultId'] === place?.row) return false;
        show();
        return true;
    };
    const onScroll = () => {
        if (!isShown()) return;
        if (settling !== 0) {
            show();
            return;
        }
        if (place) {
            const row = placeRow(list, place);
            if (!row) return;
            const target = placeScrollTop(list, row, place);
            const end = list.scrollHeight - list.clientHeight;
            // A list that got shorter can't show the place; it still can once it is as long again.
            if (Math.abs(target - list.scrollTop) < 1 || (target > end && list.scrollTop >= end - 1)) return;
        }
        const now = placeInView(list);
        if (now) set(now);
    };
    // An observer tells of each element once when it starts to observe it.
    const observed = new WeakSet<Element>();
    const resizes = new ResizeObserver((entries) => {
        const resized = entries.filter(({ target }) => {
            if (!target.isConnected) resizes.unobserve(target);
            const isNew = !observed.has(target);
            observed.add(target);
            return target === list || (!isNew && target.isConnected);
        });
        if (resized.some(({ target }) => target === list)) show();
        else if (resized.length === 0 || !backIfMoved()) return;
        settle();
    });
    resizes.observe(list);
    const watchRows = () => {
        for (const row of rowsOf(list)) if (!observed.has(row)) resizes.observe(row);
    };
    list.addEventListener('scroll', onScroll, { passive: true });
    list.style.overflowAnchor = 'none';

    return {
        /** Rows were drawn, or drawn anew. */
        drawn() {
            watchRows();
            backIfMoved();
        },
        /** Starts from where the list was left. */
        resume(from: Place | null) {
            place = from;
            at = null;
            watchRows();
            show();
            settle();
        },
        /** Scrolls there, and takes what is then at the top as the place. */
        scrollTo(top: number) {
            isAway = false;
            forget();
            watchRows();
            list.scrollTop = top;
            settle();
        },
        /** Other rows were asked for: until `scrollTo` or `back`, no place is kept. */
        leave() {
            isAway = true;
            forget();
        },
        /** They didn't come. */
        back() {
            isAway = false;
            settle();
        },
        dispose() {
            cancelAnimationFrame(settling);
            resizes.disconnect();
            list.removeEventListener('scroll', onScroll);
            storing.now();
        },
    };
}
export type ListPlace = ReturnType<typeof createPlace>;
