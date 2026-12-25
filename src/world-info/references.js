import { MENTION_CHECKS_PER_REQUEST, TEXT_LINK_READS_PER_REQUEST } from '@st/worldbuilding/protocol';

import { entryObject } from '../world-info-engine.js';
import { substituteNames } from '../name-substitution.js';
import { findKeySpans, matchKeys, parseRegexFromString } from './key-matching.js';

const PAGE = 500;
const LOOSE = { caseSensitive: false, matchWholeWords: false };

/**
 * @typedef {import('./key-matching.js').MatchDefaults} Defaults
 * @typedef {{ name1?: string, name2?: string }} MacroContext
 * @typedef {{ key: string[], caseSensitive: boolean | null, matchWholeWords: boolean | null }} EntryMatchFields
 * @typedef {{ entry: bigint, name: string, spans: [number, number][] }} Reference `entry` here and in `Link` is the id of its place in the lorebook
 * @typedef {{ entry: bigint, from: number, to: number }} Link
 */

/**
 * Cursor format: `i<place id>` or `p<position in list order>.<place id>`, then optional `n<entries already checked>`.
 * @param {string | undefined} cursor
 * @returns {{ id?: bigint, edge?: { position: number, place: bigint }, looked: number }}
 */
function parseCursor(cursor) {
    const m = typeof cursor === 'string' ? /^(?:i(\d+)|p(\d+)\.(\d+))(?:n(\d+))?$/.exec(cursor) : null;
    if (!m) return { looked: 0 };
    const looked = Number(m[4] ?? 0);
    return m[1] === undefined ? { edge: { position: Number(m[2]), place: BigInt(m[3]) }, looked } : { id: BigInt(m[1]), looked };
}

/**
 * @param {import('../entity-values.js').StoredEntity} e
 * @returns {EntryMatchFields}
 */
function matchFieldsOf(e) {
    const { key, caseSensitive, matchWholeWords } = /** @type {Record<string, any>} */ (entryObject(e) ?? {});
    return {
        key: Array.isArray(key) ? key.filter(k => typeof k === 'string') : [],
        caseSensitive: typeof caseSensitive === 'boolean' ? caseSensitive : null,
        matchWholeWords: typeof matchWholeWords === 'boolean' ? matchWholeWords : null,
    };
}

/**
 * @param {EntryMatchFields} f
 */
const flagsOf = f => ({ caseSensitive: f.caseSensitive ?? undefined, matchWholeWords: f.matchWholeWords ?? undefined });

/**
 * @param {string} raw
 * @param {MacroContext | null} macroContext
 * @returns {string | null}
 */
function nameOf(raw, macroContext) {
    if (raw.includes('{{') && macroContext === null) return null;
    const name = (macroContext ? substituteNames(raw, macroContext) : raw)?.trim();
    return name ? name : null;
}

/**
 * @param {string} text
 * @param {string} name
 * @param {EntryMatchFields} target
 * @param {Defaults} defaults
 * @returns {{ linked: boolean, spans: [number, number][], unlinked: boolean }}
 */
export function mention(text, name, target, defaults) {
    const flags = flagsOf(target);
    if (matchKeys(text, name, flags, defaults)) {
        return { linked: true, spans: findKeySpans(text, name, flags, defaults), unlinked: false };
    }
    const unlinked = !parseRegexFromString(name) && matchKeys(text, name, LOOSE);
    return { linked: false, spans: [], unlinked };
}

/**
 * Drops overlapping spans: the earliest start wins, ties go to the longest.
 * @param {Link[]} spans
 * @returns {Link[]}
 */
export function linksAmong(spans) {
    const sorted = [...spans].sort((a, b) => a.from - b.from || b.to - a.to);
    /** @type {Link[]} */
    const links = [];
    for (const span of sorted) {
        if (span.from >= (links[links.length - 1]?.to ?? 0)) links.push(span);
    }
    return links;
}

export class References {
    /**
     * @param {import('../library-engine.js').LibraryEngine} lib
     * @param {{ defaults: Defaults, macroContext?: MacroContext | null }} options
     */
    constructor(lib, { defaults, macroContext = null }) {
        this.lib = lib;
        this.store = lib.store;
        this.defaults = defaults;
        this.macroContext = macroContext;
    }

    /**
     * All spans (overlaps included) in `text` naming an entry of `book` other than `entry`. Candidates come from
     * `textLinkCandidates`, capped at `maxReads` reads; `complete` is false when the cap was hit, so names may be missing.
     * @param {bigint} book
     * @param {bigint} entry `0n` for text not in any entry (entity ids start at 1)
     * @param {string} text
     * @param {{ maxReads?: number }} [bound]
     * @returns {Promise<{ spans: Link[], complete: boolean, reads: number } | null>}
     */
    async spans(book, entry, text, bound) {
        const found = await this.spansInEach(book, entry, [text], bound);
        return found && found[0];
    }

    /**
     * spans() of each text, for far fewer reads than one at a time. `maxReads` is for each.
     * @param {bigint} book
     * @param {bigint} entry
     * @param {string[]} texts
     * @param {{ maxReads?: number }} [bound]
     * @returns {Promise<{ spans: Link[], complete: boolean, reads: number }[] | null>}
     */
    async spansInEach(book, entry, texts, { maxReads = TEXT_LINK_READS_PER_REQUEST } = {}) {
        /** @type {{ candidates: { entry: bigint, names: string[], caseSensitive: boolean | null, matchWholeWords: boolean | null }[], complete: boolean, reads: number }[] | null} */
        const found = await this.store.worldQuery('textLinkCandidates', { book, entry, texts, maxReads });
        return found && found.map(({ candidates, complete, reads }, i) => {
            /** @type {Link[]} */
            const spans = [];
            for (const candidate of candidates) {
                const target = /** @type {EntryMatchFields} */ ({ caseSensitive: candidate.caseSensitive, matchWholeWords: candidate.matchWholeWords });
                for (const raw of candidate.names) {
                    const name = nameOf(raw, this.macroContext);
                    if (name === null) continue;
                    for (const [from, to] of mention(texts[i], name, target, this.defaults).spans) spans.push({ entry: candidate.entry, from, to });
                }
            }
            return { spans, complete, reads };
        });
    }

    /**
     * spans() reduced to non-overlapping links by linksAmong().
     * @param {bigint} book
     * @param {bigint} entry
     * @param {string} text
     * @param {{ maxReads?: number }} [bound]
     * @returns {Promise<{ links: Link[], complete: boolean } | null>}
     */
    async links(book, entry, text, bound) {
        const found = await this.spans(book, entry, text, bound);
        return found === null ? null : { links: linksAmong(found.spans), complete: found.complete };
    }

    /**
     * One page of entries mentioning `entry`. Uses the name index when every name can be looked up (`scanned` false),
     * else scans the world in order. Checks at most `checksAtMost` entries; `stoppedForBound` means it hit that cap with
     * more left, resumable from `next`.
     * @param {bigint} book
     * @param {bigint} entry
     * @param {{ cursor?: string, limit?: number, withText?: boolean, checksAtMost?: number }} [page] withText: include the source entry's text in each reference
     * @returns {Promise<{ references: (Reference & { text?: string })[], unlinked: { entry: bigint, name: string }[], scanned: boolean, unresolved: string[], next: string | null, checked: number, lookedThrough: number, stoppedForBound: boolean } | null>}
     */
    async to(book, entry, { cursor, limit = 100, withText = false, checksAtMost = MENTION_CHECKS_PER_REQUEST } = {}) {
        const { id: after, edge: from, looked } = parseCursor(cursor);
        /** @type {({ place: bigint, book: bigint, entry: bigint } | null)[]} */
        const [place] = await this.store.worldQuery('places', { ids: [entry] });
        if (place?.book !== book) return null;
        const [stored] = await this.lib.entities([place.entry]);
        if (!stored) return null;
        const target = matchFieldsOf(stored);
        /** @type {string[]} */
        const names = [];
        /** @type {string[]} */
        const unresolved = [];
        for (const raw of target.key) {
            const name = nameOf(raw, this.macroContext);
            if (name === null) {
                if (raw.includes('{{')) unresolved.push(raw);
            } else {
                names.push(name);
            }
        }
        /** @type {(Reference & { text?: string })[]} */
        const references = [];
        /** @type {{ entry: bigint, name: string }[]} */
        const unlinked = [];
        let checked = 0;
        /**
         * @param {string | null} next
         * @param {boolean} scanned
         */
        const resultOf = (next, scanned) => ({
            references,
            unlinked,
            scanned,
            unresolved,
            next: next === null ? null : `${next}n${looked + checked}`,
            checked,
            lookedThrough: looked + checked,
            stoppedForBound: next !== null && checked >= checksAtMost,
        });
        if (names.length === 0) return resultOf(null, false);
        /**
         * @param {bigint} source
         * @param {string} content
         */
        const check = (source, content) => {
            let linkedName = null;
            for (const name of names) {
                const m = mention(content, name, target, this.defaults);
                if (m.linked) {
                    references.push({ entry: source, name, spans: m.spans, ...(withText ? { text: content } : {}) });
                    linkedName = name;
                    break;
                }
                if (m.unlinked) unlinked.push({ entry: source, name });
            }
            if (linkedName !== null) {
                for (let i = unlinked.length - 1; i >= 0 && unlinked[i].entry === source; i--) unlinked.splice(i, 1);
            }
        };
        /**
         * Checks `ids` in order. Returns the cursor after the last checked id when the page fills or `checksAtMost` is
         * reached, null when nothing follows, else undefined to continue.
         * @param {bigint[]} ids
         * @param {(at: number) => string} cursorAt
         * @param {boolean} more entries follow `ids`
         * @returns {Promise<string | null | undefined>}
         */
        const checkEach = async (ids, cursorAt, more) => {
            if (ids.length === 0) return null;
            /** @type {(string | null)[]} */
            const texts = await this.store.worldQuery('entryTexts', { book, entries: ids });
            for (let at = 0; at < ids.length; at++) {
                const text = texts[at];
                if (ids[at] !== entry) {
                    checked++;
                    if (text !== null) check(ids[at], text);
                }
                if (at === ids.length - 1 && !more) return null;
                if (references.length + unlinked.length >= limit || checked >= checksAtMost) return cursorAt(at);
            }
            return undefined;
        };
        const lookups = names.map(name => {
            const regex = parseRegexFromString(name);
            return regex ? { text: regex.source, regexFlags: regex.flags } : { text: name };
        });
        /** @type {bigint | undefined} */
        let afterId = after;
        for (;;) {
            /** @type {{ entries: bigint[], more: boolean } | null} */
            const page = await this.store.worldQuery('mentionCandidates', {
                book,
                names: lookups,
                limit: Math.max(1, Math.min(PAGE, checksAtMost - checked)),
                ...(afterId === undefined ? {} : { after: afterId }),
            });
            if (page === null) break;
            const ids = page.entries;
            const stop = await checkEach(ids, at => `i${ids[at]}`, page.more);
            if (stop !== undefined) return resultOf(stop, false);
            afterId = ids[ids.length - 1];
        }
        let edge = from;
        for (;;) {
            /** @type {{ entries: { id: bigint, position: number }[], more: boolean }} */
            const page = await this.store.worldQuery('entries', {
                book,
                limit: Math.max(1, Math.min(PAGE, checksAtMost - checked)),
                ...(edge === undefined ? {} : { after: edge }),
            });
            const entriesInOrder = page.entries;
            const stop = await checkEach(entriesInOrder.map(p => p.id), at => `p${entriesInOrder[at].position}.${entriesInOrder[at].id}`, page.more);
            if (stop !== undefined) return resultOf(stop, true);
            const last = entriesInOrder[entriesInOrder.length - 1];
            edge = { position: last.position, place: last.id };
        }
    }
}
