type ItemId = string | number;
type Article = { readonly item: ItemId; readonly label: string };
/** The layout data interact's feed holds; each measurement makes a new one, which is how the feed learns of it. */
type Rows = { readonly estimate: number };

/**
 * interact's feed laid out in rows as tall as each article was measured, each height kept with its article. interact's
 * own layout (`measured-rows.js`) keeps a height at the rank it was measured at, so articles added or removed above
 * leave wrong heights, and nothing measures them again.
 *
 * The order comes from `pages`, the only implementation given the articles: interact calls it when they change, after
 * noting where the first one in view was. One feed's only: the heights are held here, not in `Rows`.
 */
export function feedLayout() {
    const heights = new Map<ItemId, number>();
    let order: readonly ItemId[] = [];
    // Where each rank starts, and, last, where they all end; null once out of date.
    let starts: number[] | null = null;

    const top = ({ estimate }: Rows, rank: number): number => {
        if (starts === null) {
            starts = [0];
            for (const [at, item] of order.entries()) starts.push(starts[at]! + (heights.get(item) ?? estimate));
        }
        return starts[Math.min(rank, order.length)]!;
    };
    /** The first rank ending after pixel `y`, within `[0, count]`. */
    const rankAt = (rows: Rows, y: number, count: number): number => {
        let low = 0;
        let high = count;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (top(rows, middle + 1) <= y) low = middle + 1;
            else high = middle;
        }
        return low;
    };

    return {
        /** Every article as one page. */
        pages(collection: { readonly items: readonly Article[] }, from: ItemId | null) {
            if (from !== null) return [];
            order = collection.items.map(({ item }) => item);
            starts = null;
            return [{ cursor: null, items: collection.items, next: null }];
        },
        layout: {
            measure<R extends Rows>(rows: R, item: ItemId, _rank: number, height: number): R {
                if (heights.get(item) === height) return rows;
                heights.set(item, height);
                starts = null;
                return { ...rows };
            },
            place: (rows: Rows, rank: number) => ({ x: 0, y: top(rows, rank), width: null, height: null }),
            extent: (rows: Rows, count: number) => ({ height: top(rows, count) }),
            ranksIn: (rows: Rows, start: number, end: number, count: number) => ({
                from: rankAt(rows, Math.max(start, 0), count),
                to: Math.min(rankAt(rows, Math.max(end - 1, 0), count) + 1, count),
            }),
        },
    };
}
