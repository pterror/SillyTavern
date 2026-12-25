import { POSITION_GAP, itemField, storedValues } from './entity-values.js';


export const LINKS = 4;

/** @typedef {import('./entity-values.js').StoredEntity} StoredEntity */
/** @typedef {{ item: number, position: number, book: bigint | null }} LinkItem */

/**
 * @param {StoredEntity | null} stored
 * @returns {{ item: number, position: number, book: bigint }[]}
 */
export function storedLinks(stored) {
    return /** @type {{ item: number, position: number, book: bigint }[]} */ (linkItems(stored).filter(l => l.book !== null));
}

/**
 * @param {StoredEntity | null} stored
 * @returns {LinkItem[]}
 */
function linkItems(stored) {
    if (!stored) return [];
    const { lists, positions } = storedValues(stored);
    const texts = lists.get(LINKS) ?? [];
    return (positions.get(LINKS) ?? []).map((p, i) => ({ ...p, book: texts[i] === '' ? null : BigInt(texts[i]) }));
}

/**
 * The main world is the first link; an empty first item means no main world but extra books.
 * @param {StoredEntity | null} stored
 * @returns {{ items: LinkItem[], main: bigint | null, extras: bigint[] }}
 */
export function characterLinks(stored) {
    const all = linkItems(stored);
    const items = all.filter((l, i) => i === 0 || l.book !== null);
    const extras = /** @type {bigint[]} */ (items.slice(1).map(l => l.book));
    return { items, main: items[0]?.book ?? null, extras };
}

/**
 * @param {StoredEntity | null} stored
 * @returns {bigint[]} the main one first
 */
export const linkedBooks = stored => storedLinks(stored).map(link => link.book);

/**
 * @param {bigint | null} main
 * @param {bigint[]} extras
 * @returns {(bigint | null)[]}
 */
export function linkList(main, extras) {
    const rest = [...new Set(extras)].filter(b => b !== main);
    if (main !== null) return [main, ...rest];
    return rest.length > 0 ? [null, ...rest] : [];
}

/**
 * @param {bigint} entity
 * @param {LinkItem[]} before
 * @param {(bigint | null)[]} after
 * @param {number} [nextItem]
 * @returns {object[]}
 */
export function linkListRecords(entity, before, after, nextItem = 1 + Math.max(0, ...before.map(l => l.item))) {
    const list = LINKS;
    const had = new Map(before.map(l => [l.book, l]));
    const afterBooks = new Set(after);
    const records = [];
    for (const l of before) if (!afterBooks.has(l.book)) records.push({ kind: 'itemDelete', entity, list, item: l.item });
    const kept = after.map(b => had.get(b)).filter(l => l !== undefined);
    const best = kept.map(() => 1);
    const from = kept.map(() => -1);
    for (let i = 0; i < kept.length; i++) {
        for (let j = 0; j < i; j++) {
            if (kept[j].position < kept[i].position && best[j] + 1 > best[i]) {
                best[i] = best[j] + 1;
                from[i] = j;
            }
        }
    }
    const anchors = new Set();
    for (let i = best.indexOf(Math.max(0, ...best)); i !== -1 && kept.length > 0; i = from[i]) anchors.add(kept[i].book);
    /** @type {(number | null)[]} */
    const positions = after.map(b => (anchors.has(b) ? /** @type {any} */ (had.get(b)).position : null));
    const bookByPosition = new Map(before.filter(l => afterBooks.has(l.book) && !anchors.has(l.book)).map(l => [l.position, l.book]));
    let fits = true;
    for (let i = 0; i < after.length;) {
        if (positions[i] !== null) {
            i++;
            continue;
        }
        let j = i;
        while (j < after.length && positions[j] === null) j++;
        const lo = i > 0 ? /** @type {number} */ (positions[i - 1]) : -1;
        const hi = j < after.length ? /** @type {number} */ (positions[j]) : lo + POSITION_GAP * (j - i + 1);
        const step = Math.floor((hi - lo) / (j - i + 1));
        for (let k = i; k < j; k++) positions[k] = lo + step * (k - i + 1);
        for (let k = i; k < j; k++) {
            const by = bookByPosition.get(/** @type {number} */ (positions[k]));
            if (by !== undefined && by !== after[k]) fits = false;
        }
        if (step < 1) fits = false;
        i = j;
    }
    if (!fits) {
        const top = before.reduce((m, l) => Math.max(m, l.position), 0);
        for (let i = 0; i < after.length; i++) positions[i] = top + POSITION_GAP * (i + 1);
    }
    let item = nextItem;
    after.forEach((book, i) => {
        const position = /** @type {number} */ (positions[i]);
        const l = had.get(book);
        if (l) {
            if (l.position !== position) records.push({ kind: 'itemPlace', entity, list, item: l.item, position });
            return;
        }
        const added = item++;
        records.push({ kind: 'itemPlace', entity, list, item: added, position });
        if (book !== null) records.push({ kind: 'textValue', entity, field: itemField(list, added), text: String(book) });
    });
    return records;
}

